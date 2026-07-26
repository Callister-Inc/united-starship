import { encodeAbiParameters, getAddress, maxUint256, numberToHex, pad, toFunctionSelector, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOOKBACK,
  PERMIT2_ADDRESS,
  TOPIC_APPROVAL,
  TOPIC_APPROVAL_FOR_ALL,
  TOPIC_PERMIT2_APPROVAL,
  TOPIC_PERMIT2_PERMIT,
  decodeApprovalLog,
  formatAllowance,
  formatExpiry,
  isRangeLimitError,
  isUnlimitedAmount,
  refreshRow,
  resolveScanRange,
  revokeCall,
  riskRank,
  scanApprovals,
  setAllowanceCall,
  sortApprovalRows,
  sweepApprovalLogs,
  type ApprovalRow,
  type RpcFn,
} from '../src/approvals';
import { knownSpenderLabel } from '../src/catalog';

const OWNER = getAddress('0x1111111111111111111111111111111111111111');
const OTHER = getAddress('0x2222222222222222222222222222222222222222');
const TOKEN_A = getAddress('0xaaaa000000000000000000000000000000000001');
const TOKEN_B = getAddress('0xaaaa000000000000000000000000000000000002');
const NFT = getAddress('0xbbbb000000000000000000000000000000000001');
const SPENDER = getAddress('0xcccc000000000000000000000000000000000001');
const SPENDER_2 = getAddress('0xcccc000000000000000000000000000000000002');
const OPERATOR = getAddress('0xdddd000000000000000000000000000000000001');
const UNISWAP_V2_ROUTER = getAddress('0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D');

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
}

let logSeq = 0;
function log(address: Hex, topics: Hex[], data: Hex, block: number): FakeLog {
  logSeq += 1;
  return { address, topics, data, blockNumber: numberToHex(block), transactionHash: pad(numberToHex(logSeq), { size: 32 }), logIndex: numberToHex(logSeq) };
}

const erc20ApprovalLog = (token: Hex, owner: Hex, spender: Hex, value: bigint, block: number) =>
  log(token, [TOPIC_APPROVAL, topic(owner), topic(spender)], word(value), block);
const nftItemApprovalLog = (collection: Hex, owner: Hex, spender: Hex, tokenId: bigint, block: number) =>
  log(collection, [TOPIC_APPROVAL, topic(owner), topic(spender), word(tokenId)], '0x', block);
const forAllLog = (collection: Hex, owner: Hex, operator: Hex, approved: boolean, block: number) =>
  log(collection, [TOPIC_APPROVAL_FOR_ALL, topic(owner), topic(operator)], word(approved ? 1 : 0), block);
const permit2ApprovalLog = (owner: Hex, token: Hex, spender: Hex, amount: bigint, expiration: number, block: number) =>
  log(PERMIT2_ADDRESS, [TOPIC_PERMIT2_APPROVAL, topic(owner), topic(token), topic(spender)], `${word(amount)}${word(expiration).slice(2)}` as Hex, block);

// --- a tiny in-memory chain so the scanner can be driven end to end -------

interface FakeAsset {
  symbol?: string;
  name?: string;
  decimals?: number;
  totalSupply?: bigint;
  allowances?: Record<string, bigint>;         // `${owner}|${spender}` (lowercase)
  operators?: Record<string, boolean>;         // `${owner}|${operator}`
  itemApprovals?: Record<string, Hex>;         // tokenId -> approved address
  itemOwners?: Record<string, Hex>;            // tokenId -> holder
  interfaces?: Hex[];
}

interface FakeChain {
  latest: number;
  logs: FakeLog[];
  assets: Record<string, FakeAsset>;
  permit2?: Record<string, { amount: bigint; expiration: number; nonce: number }>; // `${owner}|${token}|${spender}`
  contracts?: Hex[];
  /** Refuse eth_getLogs ranges wider than this, the way capped RPCs do. */
  maxRange?: number;
  calls: { method: string; params: unknown[] }[];
  ranges: { from: number; to: number }[];
}

const SELECTORS = {
  allowance: toFunctionSelector('allowance(address,address)'),
  isApprovedForAll: toFunctionSelector('isApprovedForAll(address,address)'),
  getApproved: toFunctionSelector('getApproved(uint256)'),
  ownerOf: toFunctionSelector('ownerOf(uint256)'),
  totalSupply: toFunctionSelector('totalSupply()'),
  supportsInterface: toFunctionSelector('supportsInterface(bytes4)'),
  symbol: toFunctionSelector('symbol()'),
  name: toFunctionSelector('name()'),
  decimals: toFunctionSelector('decimals()'),
  permit2Allowance: toFunctionSelector('allowance(address,address,address)'),
};

function topicsMatch(logEntry: FakeLog, filter: (Hex | Hex[] | null)[] | undefined): boolean {
  if (!filter) return true;
  return filter.every((expected, index) => {
    if (expected === null || expected === undefined) return true;
    const actual = logEntry.topics[index];
    if (!actual) return false;
    const options = Array.isArray(expected) ? expected : [expected];
    return options.some((option) => option.toLowerCase() === actual.toLowerCase());
  });
}

function fakeRpc(chain: FakeChain): RpcFn {
  const asset = (address: string) => chain.assets[address.toLowerCase()];
  const decodeAddresses = (data: Hex, count: number) => Array.from({ length: count }, (_, index) => getAddress(`0x${data.slice(10 + index * 64 + 24, 10 + (index + 1) * 64)}`));
  return async <T>(method: string, params: unknown[] = []): Promise<T> => {
    chain.calls.push({ method, params });
    if (method === 'eth_blockNumber') return numberToHex(chain.latest) as T;
    if (method === 'eth_getLogs') {
      const filter = params[0] as { fromBlock: Hex; toBlock: Hex; topics?: (Hex | Hex[] | null)[] };
      const from = Number(BigInt(filter.fromBlock));
      const to = Number(BigInt(filter.toBlock));
      chain.ranges.push({ from, to });
      if (chain.maxRange !== undefined && to - from + 1 > chain.maxRange) {
        throw new Error('query returned more than 10000 results / block range is too large');
      }
      return chain.logs.filter((entry) => {
        const block = Number(BigInt(entry.blockNumber));
        return block >= from && block <= to && topicsMatch(entry, filter.topics);
      }) as T;
    }
    if (method === 'eth_getCode') {
      const address = String(params[0]).toLowerCase();
      const known = (chain.contracts ?? []).some((entry) => entry.toLowerCase() === address);
      return (known ? '0x6080604052' : '0x') as T;
    }
    if (method === 'eth_call') {
      const { to, data } = params[0] as { to: Hex; data: Hex };
      const selector = data.slice(0, 10);
      if (to.toLowerCase() === PERMIT2_ADDRESS.toLowerCase() && selector === SELECTORS.permit2Allowance) {
        const [owner, token, spender] = decodeAddresses(data, 3);
        const entry = chain.permit2?.[`${owner!.toLowerCase()}|${token!.toLowerCase()}|${spender!.toLowerCase()}`];
        if (!entry) throw new Error('execution reverted');
        return encodeAbiParameters([{ type: 'uint160' }, { type: 'uint48' }, { type: 'uint48' }], [entry.amount, entry.expiration, entry.nonce]) as T;
      }
      const target = asset(to);
      if (!target) throw new Error('execution reverted: no contract');
      if (selector === SELECTORS.allowance) {
        const [owner, spender] = decodeAddresses(data, 2);
        const value = target.allowances?.[`${owner!.toLowerCase()}|${spender!.toLowerCase()}`] ?? 0n;
        return encodeAbiParameters([{ type: 'uint256' }], [value]) as T;
      }
      if (selector === SELECTORS.isApprovedForAll) {
        const [owner, operator] = decodeAddresses(data, 2);
        return encodeAbiParameters([{ type: 'bool' }], [Boolean(target.operators?.[`${owner!.toLowerCase()}|${operator!.toLowerCase()}`])]) as T;
      }
      if (selector === SELECTORS.getApproved) {
        const tokenId = BigInt(`0x${data.slice(10)}`).toString(10);
        return encodeAbiParameters([{ type: 'address' }], [target.itemApprovals?.[tokenId] ?? ZERO]) as T;
      }
      if (selector === SELECTORS.ownerOf) {
        const tokenId = BigInt(`0x${data.slice(10)}`).toString(10);
        const holder = target.itemOwners?.[tokenId];
        if (!holder) throw new Error('execution reverted: nonexistent token');
        return encodeAbiParameters([{ type: 'address' }], [holder]) as T;
      }
      if (selector === SELECTORS.totalSupply) {
        if (target.totalSupply === undefined) throw new Error('execution reverted');
        return encodeAbiParameters([{ type: 'uint256' }], [target.totalSupply]) as T;
      }
      if (selector === SELECTORS.supportsInterface) {
        const id = `0x${data.slice(10, 18)}`.toLowerCase();
        return encodeAbiParameters([{ type: 'bool' }], [(target.interfaces ?? []).some((entry) => entry.toLowerCase() === id)]) as T;
      }
      if (selector === SELECTORS.symbol) {
        if (!target.symbol) throw new Error('execution reverted');
        return encodeAbiParameters([{ type: 'string' }], [target.symbol]) as T;
      }
      if (selector === SELECTORS.name) {
        if (!target.name) throw new Error('execution reverted');
        return encodeAbiParameters([{ type: 'string' }], [target.name]) as T;
      }
      if (selector === SELECTORS.decimals) {
        if (target.decimals === undefined) throw new Error('execution reverted');
        return encodeAbiParameters([{ type: 'uint8' }], [target.decimals]) as T;
      }
      throw new Error(`unexpected eth_call ${selector}`);
    }
    throw new Error(`unexpected method ${method}`);
  };
}

const emptyChain = (): FakeChain => ({ latest: 0, logs: [], assets: {}, calls: [], ranges: [] });

// --- event signatures -----------------------------------------------------

describe('approval event topics', () => {
  it('matches the canonical published topic hashes', () => {
    // Guards against a typo in the event signatures: these two are fixed by the ERC-20 /
    // ERC-721 / ERC-1155 standards and are the same on every chain.
    expect(TOPIC_APPROVAL).toBe('0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925');
    expect(TOPIC_APPROVAL_FOR_ALL).toBe('0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31');
    // Permit2's Approval/Permit differ from the ERC-20 Approval topic, which is what makes
    // one combined eth_getLogs filter safe.
    expect(TOPIC_PERMIT2_APPROVAL).not.toBe(TOPIC_APPROVAL);
    expect(new Set([TOPIC_APPROVAL, TOPIC_APPROVAL_FOR_ALL, TOPIC_PERMIT2_APPROVAL, TOPIC_PERMIT2_PERMIT]).size).toBe(4);
  });
});

describe('decodeApprovalLog', () => {
  it('separates ERC-20 allowances from single-item ERC-721 approvals by topic count', () => {
    const erc20 = decodeApprovalLog(erc20ApprovalLog(TOKEN_A, OWNER, SPENDER, 100n, 5), OWNER);
    expect(erc20).toMatchObject({ kind: 'erc20', asset: TOKEN_A, spender: SPENDER, block: 5 });
    const item = decodeApprovalLog(nftItemApprovalLog(NFT, OWNER, SPENDER, 7n, 6), OWNER);
    expect(item).toMatchObject({ kind: 'nft-token', asset: NFT, spender: SPENDER, tokenId: 7n });
  });

  it('decodes ApprovalForAll and Permit2 allowances', () => {
    expect(decodeApprovalLog(forAllLog(NFT, OWNER, OPERATOR, true, 9), OWNER)).toMatchObject({ kind: 'nft-all', asset: NFT, spender: OPERATOR });
    expect(decodeApprovalLog(permit2ApprovalLog(OWNER, TOKEN_A, SPENDER, 42n, 999, 10), OWNER))
      .toMatchObject({ kind: 'permit2', asset: TOKEN_A, spender: SPENDER });
    // In the wild a Permit2 allowance is usually granted by signature, which emits Permit
    // (4 topics + amount/expiration/nonce) rather than Approval.
    const permitLog = log(
      PERMIT2_ADDRESS,
      [TOPIC_PERMIT2_PERMIT, topic(OWNER), topic(TOKEN_B), topic(SPENDER_2)],
      `${word(7n)}${word(4_000_000_000).slice(2)}${word(1).slice(2)}` as Hex,
      11,
    );
    expect(decodeApprovalLog(permitLog, OWNER)).toMatchObject({ kind: 'permit2', asset: TOKEN_B, spender: SPENDER_2, contract: PERMIT2_ADDRESS });
  });

  it('ignores approvals to the zero address, which are revocations, not grants', () => {
    // Clearing an ERC-721 item approval is approve(address(0), tokenId) and emits an
    // Approval log; counting it would make every revoke reappear as a live row.
    expect(decodeApprovalLog(nftItemApprovalLog(NFT, OWNER, ZERO, 7n, 11), OWNER)).toBeNull();
    expect(decodeApprovalLog(erc20ApprovalLog(TOKEN_A, OWNER, ZERO, 5n, 12), OWNER)).toBeNull();
    expect(decodeApprovalLog(forAllLog(NFT, OWNER, ZERO, true, 13), OWNER)).toBeNull();
  });

  it('ignores logs for another owner and Permit2 signatures from other contracts', () => {
    expect(decodeApprovalLog(erc20ApprovalLog(TOKEN_A, OTHER, SPENDER, 1n, 3), OWNER)).toBeNull();
    const impostor = log(TOKEN_A, [TOPIC_PERMIT2_APPROVAL, topic(OWNER), topic(TOKEN_B), topic(SPENDER)], word(1n), 4);
    expect(decodeApprovalLog(impostor, OWNER)).toBeNull();
  });
});

// --- risk classification --------------------------------------------------

describe('unlimited detection', () => {
  it('flags the type maximum and the near-max sentinels', () => {
    expect(isUnlimitedAmount(maxUint256)).toBe(true);
    expect(isUnlimitedAmount(2n ** 255n)).toBe(true);
    expect(isUnlimitedAmount((1n << 160n) - 1n, 160)).toBe(true);
  });

  it('does not flag ordinary allowances, however large', () => {
    expect(isUnlimitedAmount(0n)).toBe(false);
    expect(isUnlimitedAmount(10n ** 30n)).toBe(false); // a trillion 18-decimal tokens
    expect(isUnlimitedAmount((1n << 96n) - 1n, 160)).toBe(false);
  });
});

describe('sorting', () => {
  const row = (over: Partial<ApprovalRow>): ApprovalRow => ({
    id: over.id ?? Math.random().toString(36), kind: 'erc20', contract: TOKEN_A, asset: TOKEN_A, spender: SPENDER,
    unlimited: false, lastBlock: 1, ...over,
  });

  it('puts unlimited first, then blanket NFT operators, then over-supply, then value desc', () => {
    const unlimited = row({ id: 'u', unlimited: true, value: `0x${maxUint256.toString(16)}` });
    const nftAll = row({ id: 'n', kind: 'nft-all', unlimited: true });
    const oversupply = row({ id: 'o', exceedsSupply: true, value: '0x64', decimals: 0 });
    const small = row({ id: 's', value: '0x5', decimals: 0 });
    const big = row({ id: 'b', value: '0x3e8', decimals: 0 });
    const item = row({ id: 'i', kind: 'nft-token', tokenId: '1' });
    expect(sortApprovalRows([small, item, oversupply, nftAll, big, unlimited]).map((entry) => entry.id))
      .toEqual(['u', 'n', 'o', 'b', 's', 'i']);
    expect(riskRank(nftAll)).toBe(1);
  });

  it('formats Permit2 expirations without ever throwing on out-of-range values', () => {
    // uint48 max is Permit2's idiomatic "never expires"; feeding it to Date throws
    // "Invalid time value", which took the whole approvals view down before this guard.
    expect(formatExpiry(2 ** 48 - 1)).toBe('no expiry');
    expect(formatExpiry(0)).toBe('no expiry');
    expect(formatExpiry(undefined)).toBe('no expiry');
    expect(formatExpiry(1_767_225_600)).toBe('2026-01-01 00:00');
  });

  it('renders UNLIMITED and NFT scope instead of a number', () => {
    expect(formatAllowance(row({ unlimited: true, value: `0x${maxUint256.toString(16)}` }))).toBe('UNLIMITED');
    expect(formatAllowance(row({ kind: 'nft-all', unlimited: true }))).toBe('All items');
    expect(formatAllowance(row({ kind: 'nft-token', tokenId: '42' }))).toBe('Item #42');
    expect(formatAllowance(row({ value: '0x3b9aca00', decimals: 6 }))).toBe('1,000');
  });
});

// --- scan range + chunking ------------------------------------------------

describe('resolveScanRange', () => {
  it('prefers an explicit from-block, then a lookback, then the fork point', () => {
    expect(resolveScanRange({ latest: 100, fromBlock: 20, lookback: 5, forkBlock: 90 })).toEqual({ from: 20, to: 100 });
    expect(resolveScanRange({ latest: 100, lookback: 5, forkBlock: 90 })).toEqual({ from: 95, to: 100 });
    expect(resolveScanRange({ latest: 21_000_010, forkBlock: 21_000_000 })).toEqual({ from: 21_000_000, to: 21_000_010 });
  });

  it('falls back to a bounded lookback and clamps to the chain', () => {
    expect(resolveScanRange({ latest: 10_000 })).toEqual({ from: 10_000 - DEFAULT_LOOKBACK, to: 10_000 });
    expect(resolveScanRange({ latest: 12 })).toEqual({ from: 0, to: 12 }); // a fresh anvil: whole chain
    expect(resolveScanRange({ latest: 50, fromBlock: 900 })).toEqual({ from: 50, to: 50 });
  });
});

describe('isRangeLimitError', () => {
  it('recognises range/result caps and not real failures', () => {
    expect(isRangeLimitError(new Error('query returned more than 10000 results'))).toBe(true);
    expect(isRangeLimitError(new Error('exceed maximum block range: 5000'))).toBe(true);
    expect(isRangeLimitError(Object.assign(new Error('limit exceeded'), { code: -32005 }))).toBe(true);
    expect(isRangeLimitError(new Error('Failed to fetch'))).toBe(false);
    expect(isRangeLimitError(new Error('execution reverted'))).toBe(false);
  });
});

describe('sweepApprovalLogs', () => {
  it('chunks a wide range, backs off when the RPC caps it, and covers every block exactly once', async () => {
    const chain = emptyChain();
    chain.latest = 10_000;
    chain.maxRange = 1_000;
    chain.logs = [erc20ApprovalLog(TOKEN_A, OWNER, SPENDER, 5n, 9_998)];
    const result = await sweepApprovalLogs({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 10_000, chunkSize: 20_000 });
    expect(result.cancelled).toBe(false);
    expect(result.candidates.size).toBe(1);
    const accepted = chain.ranges.filter((range) => range.to - range.from + 1 <= 1_000).sort((a, b) => a.from - b.from);
    expect(accepted[0]!.from).toBe(0);
    expect(accepted.at(-1)!.to).toBe(10_000);
    for (const [index, range] of accepted.entries()) {
      if (index > 0) expect(range.from).toBe(accepted[index - 1]!.to + 1); // contiguous, no gaps or overlap
    }
    expect(chain.ranges.some((range) => range.to - range.from + 1 > 1_000)).toBe(true); // it really did back off
  });

  it('keeps only the most recent log per (asset, spender) pair', async () => {
    const chain = emptyChain();
    chain.latest = 30;
    chain.logs = [
      erc20ApprovalLog(TOKEN_A, OWNER, SPENDER, 1n, 10),
      erc20ApprovalLog(TOKEN_A, OWNER, SPENDER, 2n, 20),
      erc20ApprovalLog(TOKEN_A, OWNER, SPENDER_2, 3n, 11),
    ];
    const result = await sweepApprovalLogs({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 30 });
    expect([...result.candidates.values()].map((entry) => entry.block).sort()).toEqual([11, 20]);
  });

  it('stops when cancelled mid-sweep', async () => {
    const chain = emptyChain();
    chain.latest = 5_000;
    let seen = 0;
    const result = await sweepApprovalLogs({
      rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 5_000, chunkSize: 100,
      shouldCancel: () => ++seen > 3,
    });
    expect(result.cancelled).toBe(true);
    expect(chain.ranges.length).toBeLessThan(10);
  });
});

// --- full scan ------------------------------------------------------------

function busyChain(): FakeChain {
  const chain = emptyChain();
  chain.latest = 200;
  chain.contracts = [SPENDER, OPERATOR, UNISWAP_V2_ROUTER];
  chain.assets = {
    [TOKEN_A.toLowerCase()]: {
      symbol: 'AAA', name: 'Token A', decimals: 18, totalSupply: 1_000n * 10n ** 18n,
      allowances: {
        [`${OWNER.toLowerCase()}|${SPENDER.toLowerCase()}`]: maxUint256,
        [`${OWNER.toLowerCase()}|${UNISWAP_V2_ROUTER.toLowerCase()}`]: 5n * 10n ** 18n,
        [`${OWNER.toLowerCase()}|${SPENDER_2.toLowerCase()}`]: 0n, // already revoked on chain
      },
    },
    [TOKEN_B.toLowerCase()]: {
      symbol: 'BBB', decimals: 6, totalSupply: 1_000_000n,
      allowances: { [`${OWNER.toLowerCase()}|${SPENDER.toLowerCase()}`]: 2_000_000n }, // above total supply
    },
    [NFT.toLowerCase()]: {
      symbol: 'NFT', name: 'Pixels', interfaces: ['0x80ac58cd'],
      operators: { [`${OWNER.toLowerCase()}|${OPERATOR.toLowerCase()}`]: true, [`${OWNER.toLowerCase()}|${SPENDER_2.toLowerCase()}`]: false },
      itemApprovals: { '7': SPENDER },
      itemOwners: { '7': OWNER },
    },
  };
  chain.permit2 = {
    [`${OWNER.toLowerCase()}|${TOKEN_A.toLowerCase()}|${SPENDER.toLowerCase()}`]: { amount: (1n << 160n) - 1n, expiration: 4_000_000_000, nonce: 0 },
    [`${OWNER.toLowerCase()}|${TOKEN_B.toLowerCase()}|${SPENDER_2.toLowerCase()}`]: { amount: 5n, expiration: 1_000, nonce: 0 }, // expired
  };
  chain.logs = [
    erc20ApprovalLog(TOKEN_A, OWNER, SPENDER, maxUint256, 100),
    erc20ApprovalLog(TOKEN_A, OWNER, UNISWAP_V2_ROUTER, 5n * 10n ** 18n, 101),
    erc20ApprovalLog(TOKEN_A, OWNER, SPENDER_2, 7n, 102),
    erc20ApprovalLog(TOKEN_B, OWNER, SPENDER, 2_000_000n, 103),
    erc20ApprovalLog(TOKEN_A, OTHER, SPENDER, 9n, 104), // someone else's approval
    forAllLog(NFT, OWNER, OPERATOR, true, 105),
    forAllLog(NFT, OWNER, SPENDER_2, false, 106),
    nftItemApprovalLog(NFT, OWNER, SPENDER, 7n, 107),
    permit2ApprovalLog(OWNER, TOKEN_A, SPENDER, (1n << 160n) - 1n, 4_000_000_000, 108),
    permit2ApprovalLog(OWNER, TOKEN_B, SPENDER_2, 5n, 1_000, 109),
  ];
  return chain;
}

describe('scanApprovals', () => {
  it('reports only approvals that are still live, with live values and honest labels', async () => {
    const chain = busyChain();
    const progress: string[] = [];
    const result = await scanApprovals({
      rpc: fakeRpc(chain),
      owner: OWNER,
      fromBlock: 0,
      toBlock: 200,
      chunkSize: 50,
      hints: [{ address: TOKEN_B, symbol: 'BBB', name: 'Token B', decimals: 6, logo: 'logos/tokens/bbb.svg' }],
      now: 2_000_000_000,
      onProgress: (entry) => { progress.push(entry.phase); },
    });
    const byId = new Map(result.rows.map((row) => [row.id, row]));

    // the zero allowance and the revoked operator never make it to the UI
    expect(byId.has(`erc20:${TOKEN_A.toLowerCase()}:${SPENDER_2.toLowerCase()}`)).toBe(false);
    expect(byId.has(`nft-all:${NFT.toLowerCase()}:${SPENDER_2.toLowerCase()}`)).toBe(false);
    // nor does an expired Permit2 allowance, nor another account's approval
    expect(byId.has(`permit2:${TOKEN_B.toLowerCase()}:${SPENDER_2.toLowerCase()}`)).toBe(false);
    expect(result.rows.every((row) => row.spender !== OTHER)).toBe(true);

    // what is left: 3 live ERC-20 allowances, 1 blanket operator, 1 item approval, 1 Permit2
    expect(result.rows).toHaveLength(6);
    const unlimited = byId.get(`erc20:${TOKEN_A.toLowerCase()}:${SPENDER.toLowerCase()}`)!;
    expect(unlimited).toMatchObject({ kind: 'erc20', unlimited: true, symbol: 'AAA', decimals: 18, spenderIsContract: true });
    expect(BigInt(unlimited.value!)).toBe(maxUint256);

    const overSupply = byId.get(`erc20:${TOKEN_B.toLowerCase()}:${SPENDER.toLowerCase()}`)!;
    expect(overSupply).toMatchObject({ unlimited: false, exceedsSupply: true, symbol: 'BBB', decimals: 6, logo: 'logos/tokens/bbb.svg' });

    const router = byId.get(`erc20:${TOKEN_A.toLowerCase()}:${UNISWAP_V2_ROUTER.toLowerCase()}`)!;
    expect(router.spenderLabel).toBe('Uniswap V2 Router 02'); // labelled only because it is a known canonical address
    expect(byId.get(`erc20:${TOKEN_B.toLowerCase()}:${SPENDER.toLowerCase()}`)!.spenderLabel).toBeUndefined();

    expect(byId.get(`nft-all:${NFT.toLowerCase()}:${OPERATOR.toLowerCase()}`)).toMatchObject({ unlimited: true, standard: 'erc721', symbol: 'NFT' });
    expect(byId.get(`nft-token:${NFT.toLowerCase()}:${SPENDER.toLowerCase()}:7`)).toMatchObject({ kind: 'nft-token', tokenId: '7' });
    expect(byId.get(`permit2:${TOKEN_A.toLowerCase()}:${SPENDER.toLowerCase()}`)).toMatchObject({ kind: 'permit2', unlimited: true, contract: PERMIT2_ADDRESS });

    // riskiest first
    expect(result.rows[0]!.unlimited).toBe(true);
    expect(result.rows.at(-1)!.kind).toBe('nft-token');
    expect(progress).toContain('logs');
    expect(progress).toContain('confirm');
  });

  it('drops a single-item approval that the chain reports as cleared', async () => {
    const chain = busyChain();
    chain.assets[NFT.toLowerCase()]!.itemApprovals = { '7': ZERO }; // revoked on chain
    const result = await scanApprovals({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 200, now: 2_000_000_000 });
    expect(result.rows.some((row) => row.kind === 'nft-token')).toBe(false);
  });

  it('drops a single-item approval once the account no longer holds the item', async () => {
    const chain = busyChain();
    chain.assets[NFT.toLowerCase()]!.itemOwners = { '7': OTHER };
    const result = await scanApprovals({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 200, now: 2_000_000_000 });
    expect(result.rows.some((row) => row.kind === 'nft-token')).toBe(false);
  });

  it('scans a whole fresh chain and finds nothing when there are no approvals', async () => {
    const chain = emptyChain();
    chain.latest = 12;
    const result = await scanApprovals({ rpc: fakeRpc(chain), owner: OWNER, fromBlock: 0, toBlock: 12 });
    expect(result.rows).toEqual([]);
    expect(result.candidates).toBe(0);
  });
});

// --- revoke / edit --------------------------------------------------------

describe('revoke and edit calls', () => {
  const base: ApprovalRow = { id: 'x', kind: 'erc20', contract: TOKEN_A, asset: TOKEN_A, spender: SPENDER, unlimited: true, lastBlock: 1, decimals: 18 };

  it('builds approve(spender, 0) for ERC-20', () => {
    const call = revokeCall(base);
    expect(call.to).toBe(TOKEN_A);
    expect(call.data).toBe(`0x095ea7b3${topic(SPENDER).slice(2)}${word(0).slice(2)}`);
  });

  it('builds setApprovalForAll(operator, false) for a blanket NFT operator', () => {
    const call = revokeCall({ ...base, kind: 'nft-all', contract: NFT, asset: NFT, spender: OPERATOR });
    expect(call.to).toBe(NFT);
    expect(call.data).toBe(`0xa22cb465${topic(OPERATOR).slice(2)}${word(0).slice(2)}`);
  });

  it('clears a single ERC-721 item approval with the zero address', () => {
    const call = revokeCall({ ...base, kind: 'nft-token', contract: NFT, asset: NFT, tokenId: '7' });
    expect(call.data).toBe(`0x095ea7b3${topic(ZERO).slice(2)}${word(7).slice(2)}`);
  });

  it('zeroes a Permit2 allowance on Permit2 itself', () => {
    const call = revokeCall({ ...base, kind: 'permit2', contract: PERMIT2_ADDRESS });
    expect(call.to).toBe(PERMIT2_ADDRESS);
    expect(call.data.startsWith(toFunctionSelector('approve(address,address,uint160,uint48)'))).toBe(true);
    expect(call.data.endsWith(`${word(0).slice(2)}${word(0).slice(2)}`)).toBe(true);
  });

  it('sets an exact allowance and refuses kinds that have no amount', () => {
    expect(setAllowanceCall(base, 1_000n).data).toBe(`0x095ea7b3${topic(SPENDER).slice(2)}${word(1_000).slice(2)}`);
    expect(() => setAllowanceCall({ ...base, kind: 'nft-all' }, 1n)).toThrow(/ERC-20 and Permit2/);
    expect(() => setAllowanceCall(base, -1n)).toThrow(/negative/);
    expect(() => setAllowanceCall({ ...base, kind: 'permit2' }, 1n << 160n)).toThrow(/uint160/);
  });
});

describe('refreshRow', () => {
  it('marks a row revoked once the chain reads zero, and keeps live values otherwise', async () => {
    const chain = busyChain();
    const rpc = fakeRpc(chain);
    const row: ApprovalRow = { id: 'x', kind: 'erc20', contract: TOKEN_A, asset: TOKEN_A, spender: SPENDER, unlimited: true, lastBlock: 100, decimals: 18, value: `0x${maxUint256.toString(16)}` };
    const still = await refreshRow(rpc, OWNER, row);
    expect(still).toMatchObject({ unlimited: true, revoked: false });

    chain.assets[TOKEN_A.toLowerCase()]!.allowances![`${OWNER.toLowerCase()}|${SPENDER.toLowerCase()}`] = 0n;
    const after = await refreshRow(rpc, OWNER, row);
    expect(after).toMatchObject({ revoked: true, unlimited: false, value: '0x0', formatted: '0' });
  });

  it('re-derives the over-supply flag from the stored total supply', async () => {
    const chain = busyChain();
    const row: ApprovalRow = {
      id: 'y', kind: 'erc20', contract: TOKEN_B, asset: TOKEN_B, spender: SPENDER, unlimited: false, lastBlock: 103,
      decimals: 6, value: '0x1e8480', totalSupply: `0xf4240`, exceedsSupply: true,
    };
    const refreshed = await refreshRow(fakeRpc(chain), OWNER, row);
    expect(refreshed.exceedsSupply).toBe(true);
    chain.assets[TOKEN_B.toLowerCase()]!.allowances![`${OWNER.toLowerCase()}|${SPENDER.toLowerCase()}`] = 1n;
    expect((await refreshRow(fakeRpc(chain), OWNER, row)).exceedsSupply).toBe(false);
  });
});

describe('spender labels', () => {
  it('labels only canonical known addresses and never invents one', () => {
    expect(knownSpenderLabel(PERMIT2_ADDRESS)).toBe('Uniswap Permit2');
    expect(knownSpenderLabel(UNISWAP_V2_ROUTER.toLowerCase())).toBe('Uniswap V2 Router 02');
    expect(knownSpenderLabel('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48')).toBe('USDC token contract');
    expect(knownSpenderLabel(SPENDER)).toBeUndefined();
  });
});
