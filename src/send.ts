import { encodeFunctionData, formatUnits, getAddress, parseUnits, type Hex } from 'viem';

// United Starship send: build and describe the exact transfer that will be signed.
//
// Everything here is pure. The service worker uses it to build calldata and the popup
// imports the same builders and formatters, so the confirmation card shows the call that
// actually gets signed rather than a re-description of it (the approvals tab works the same
// way). Nothing in this file touches the network: gas, nonce and fees come from the user's
// configured RPC through the service worker.
//
// Amounts never go through a float. The user types a decimal string, `parseAmount` turns it
// into base units with the asset's own decimals, and every balance is carried as a bigint or
// a decimal string produced by `formatUnits`. `Number()` is used only for display.

export type SendAssetKind = 'native' | 'erc20' | 'erc721' | 'erc1155';

/**
 * What a persisted record is a record OF. The transfer kinds are what the wallet's own Send
 * screen produces; `contract` is everything a connected site asks for through
 * `eth_sendTransaction` - a contract call, or a contract creation, neither of which is a
 * transfer and neither of which can honestly be squeezed into one. Kept separate from
 * `SendAssetKind` so the transfer draft cannot accidentally become a contract interaction.
 */
export type SendRecordKind = SendAssetKind | 'contract';

/** What the user is trying to send, before any RPC work. */
export interface SendDraft {
  kind: SendAssetKind;
  to: Hex;
  /** Contract address for every non-native kind. */
  asset?: Hex;
  /** Base units for the fungible kinds; ERC-1155 copies for `erc1155`. */
  amount?: bigint;
  tokenId?: string;
}

/** The literal transaction fields the transfer resolves to. */
export interface SendCall {
  to: Hex;
  data: Hex;
  value: bigint;
  /** Human rendering of the call, e.g. `transfer(0x…, 1000000)`. */
  summary: string;
}

export interface RecipientCheck {
  address: Hex;
  /** Things worth saying out loud before signing. Never blocking - this wallet does what it is told. */
  warnings: string[];
}

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Hex;
export const NATIVE_DECIMALS = 18;

// One ABI per standard on purpose: ERC-721 and ERC-1155 both define `safeTransferFrom`, and
// merging them into a single ABI makes `functionName: 'safeTransferFrom'` ambiguous.
const erc20Abi = [
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
] as const;

const erc721Abi = [
  { type: 'function', name: 'safeTransferFrom', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], outputs: [] },
] as const;

const erc1155Abi = [
  { type: 'function', name: 'safeTransferFrom', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }], outputs: [] },
] as const;

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Parse and checksum-verify an address the user typed or pasted.
 *
 * viem's `getAddress` does NOT reject a bad checksum - it silently re-checksums whatever it
 * is given, so a single mistyped character in a checksummed address would sail through. The
 * EIP-55 check is therefore done here: a *mixed-case* address carries a checksum and must
 * match it, while an all-lower or all-upper address carries none and can only be taken at
 * face value.
 */
export function normalizeAddress(input: string, label = 'address'): Hex {
  const text = input.trim();
  if (!text) throw new Error(`Enter ${label === 'address' ? 'an address' : `a ${label}`}`);
  if (/\.(eth|xyz|crypto|nft)$/i.test(text)) {
    throw new Error('Names are not resolved - the wallet makes no lookups beyond your configured RPC. Paste the 0x address.');
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(text)) throw new Error(`That is not a 20-byte 0x… ${label}`);
  const body = text.slice(2);
  const checksummed = getAddress(text) as Hex;
  const carriesChecksum = body !== body.toLowerCase() && body !== body.toUpperCase();
  if (carriesChecksum && checksummed !== text) {
    throw new Error(`That ${label} fails its EIP-55 checksum, so it has a typo. Re-copy it from the source.`);
  }
  return checksummed;
}

/**
 * Validate a pasted recipient. Malformed input is rejected outright; a zero address or a
 * self-send is surfaced as a warning, because both are legal transactions the user may
 * genuinely mean and this wallet does not overrule its user.
 */
export function normalizeRecipient(input: string, from?: Hex): RecipientCheck {
  const address = normalizeAddress(input, 'recipient address');
  const warnings: string[] = [];
  if (sameAddress(address, ZERO_ADDRESS)) {
    warnings.push('This is the zero address. Anything sent there is burned and can never be recovered.');
  }
  if (from && sameAddress(address, from)) warnings.push('The recipient is the sending account itself.');
  return { address, warnings };
}

/**
 * A decimal amount string to base units. viem's `parseUnits` silently *rounds* a fraction
 * longer than the asset's decimals, so over-precise input is rejected here instead: quietly
 * changing the number someone typed is worse than refusing it.
 */
export function parseAmount(input: string, decimals: number): bigint {
  const text = input.trim();
  if (!text) throw new Error('Enter an amount');
  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw new Error('Enter the amount as a plain number, e.g. 1.5 - no commas, exponents or minus signs');
  }
  const fraction = text.split('.')[1] ?? '';
  if (fraction.length > decimals) {
    throw new Error(decimals === 0
      ? 'This asset has no decimals - enter a whole number'
      : `This asset holds ${decimals} decimal places; that amount has ${fraction.length}`);
  }
  return parseUnits(text, decimals);
}

/** A whole-number count of ERC-1155 copies. */
export function parseTokenCount(input: string): bigint {
  const text = input.trim();
  if (!/^\d+$/.test(text)) throw new Error('Enter a whole number of items');
  const value = BigInt(text);
  if (value === 0n) throw new Error('Enter at least one item');
  return value;
}

export function parseTokenId(input: string): string {
  const text = input.trim();
  if (!/^\d+$/.test(text)) throw new Error('Token IDs are whole numbers');
  return BigInt(text).toString(10);
}

export function erc20TransferCall(token: Hex, to: Hex, amount: bigint): SendCall {
  if (amount < 0n) throw new Error('Amount cannot be negative');
  return {
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, amount] }),
    value: 0n,
    summary: `transfer(${to}, ${amount})`,
  };
}

export function erc721TransferCall(collection: Hex, from: Hex, to: Hex, tokenId: bigint): SendCall {
  return {
    to: collection,
    data: encodeFunctionData({ abi: erc721Abi, functionName: 'safeTransferFrom', args: [from, to, tokenId] }),
    value: 0n,
    summary: `safeTransferFrom(${from}, ${to}, ${tokenId})`,
  };
}

export function erc1155TransferCall(collection: Hex, from: Hex, to: Hex, tokenId: bigint, amount: bigint): SendCall {
  return {
    to: collection,
    data: encodeFunctionData({ abi: erc1155Abi, functionName: 'safeTransferFrom', args: [from, to, tokenId, amount, '0x'] }),
    value: 0n,
    summary: `safeTransferFrom(${from}, ${to}, ${tokenId}, ${amount}, 0x)`,
  };
}

export function nativeTransferCall(to: Hex, amount: bigint): SendCall {
  if (amount < 0n) throw new Error('Amount cannot be negative');
  return { to, data: '0x', value: amount, summary: `send ${amount} wei to ${to}` };
}

/** The single entry point: a draft becomes exactly one call. */
export function buildSendCall(draft: SendDraft, from: Hex): SendCall {
  switch (draft.kind) {
    case 'native':
      return nativeTransferCall(draft.to, draft.amount ?? 0n);
    case 'erc20': {
      if (!draft.asset) throw new Error('Pick a token to send');
      return erc20TransferCall(draft.asset, draft.to, draft.amount ?? 0n);
    }
    case 'erc721': {
      if (!draft.asset) throw new Error('Pick a collection to send from');
      if (draft.tokenId === undefined) throw new Error('An NFT transfer needs a token ID');
      return erc721TransferCall(draft.asset, from, draft.to, BigInt(draft.tokenId));
    }
    case 'erc1155': {
      if (!draft.asset) throw new Error('Pick a collection to send from');
      if (draft.tokenId === undefined) throw new Error('An NFT transfer needs a token ID');
      return erc1155TransferCall(draft.asset, from, draft.to, BigInt(draft.tokenId), draft.amount ?? 1n);
    }
  }
}

// --- fees -----------------------------------------------------------------

/**
 * The fee ceiling for a prepared transaction. EIP-1559 transactions are budgeted at
 * `maxFeePerGas` (what the sender can actually be charged at most), legacy ones at
 * `gasPrice`.
 */
export interface FeeQuote {
  gas: string;              // hex quantity
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  gasPrice?: string;
  /** gas x per-gas ceiling, in wei, as a hex quantity. */
  feeWei: string;
}

export function feeCeiling(gas: bigint, maxFeePerGas?: bigint, gasPrice?: bigint): bigint {
  const perGas = maxFeePerGas ?? gasPrice ?? 0n;
  return gas * perGas;
}

/**
 * How much native coin can actually leave the account: the balance minus the whole fee
 * ceiling. Derived from the quote's own gas and fee numbers rather than recomputed, so Max
 * can never disagree with the transaction that gets built from it.
 */
export function maxSendableNative(balance: bigint, feeWei: bigint): bigint {
  const spendable = balance - feeWei;
  return spendable > 0n ? spendable : 0n;
}

/** Fixed-precision rendering that never routes an amount through a float. */
export function formatAmount(value: bigint, decimals: number): string {
  return formatUnits(value, decimals);
}

/**
 * A per-gas price, in gwei. A gas price rendered in whole coin units collapses to `0` - a
 * 1.6 gwei tip is 0.0000000016 ETH - so the conventional unit is the only readable one.
 */
export function formatGasPrice(wei: bigint): string {
  const gwei = formatUnits(wei, 9);
  const asNumber = Number(gwei);
  if (!Number.isFinite(asNumber)) return `${gwei} gwei`;
  return `${asNumber.toLocaleString(undefined, { maximumFractionDigits: asNumber < 1 ? 6 : 3 })} gwei`;
}

/** Compact display of a wei figure, e.g. `0.000021 ETH`. */
export function formatFee(feeWei: bigint, symbol: string): string {
  const whole = formatUnits(feeWei, NATIVE_DECIMALS);
  const asNumber = Number(whole);
  if (!Number.isFinite(asNumber) || asNumber === 0) return `${whole} ${symbol}`;
  return `${asNumber.toLocaleString(undefined, { maximumFractionDigits: asNumber < 1 ? 8 : 6 })} ${symbol}`;
}

/**
 * A priced transfer: the exact call, what the node says it costs, and the balances it will
 * move against. Built by the service worker, rendered by the popup's review card.
 */
export interface SendQuote {
  kind: SendAssetKind;
  from: Hex;
  to: Hex;
  asset?: Hex;
  symbol: string;
  decimals: number;
  amount: string;
  tokenId?: string;
  call: { to: Hex; data: Hex; value: Hex; summary: string };
  gas: Hex;
  maxFeePerGas?: Hex;
  maxPriorityFeePerGas?: Hex;
  gasPrice?: Hex;
  feeWei: Hex;
  /** Balance of the asset being sent, in its own base units. */
  assetBalance: Hex;
  nativeBalance: Hex;
  /**
   * The largest amount that can be sent, in whole units, derived from THIS quote's gas and
   * fee numbers. The popup's Max fills straight from here - recomputing it from the balance
   * would disagree with the transaction actually built and fail on "insufficient funds".
   */
  spendable: string;
  networkName: string;
  chainId: Hex;
  rpcUrl: string;
  nativeSymbol: string;
  warnings: string[];
  recipientIsContract: boolean;
}

// --- persisted send records ----------------------------------------------

/**
 * One send, from the moment it is signed. Persisted in `chrome.storage.local` so the popup
 * can be closed and reopened while it mines - and, critically, so the hash is durable before
 * the receipt wait begins: an MV3 service worker can be evicted mid-wait, and a send whose
 * hash was only ever held in memory would vanish into a silent hang.
 */
export interface SendRecord {
  id: string;
  /** The wallet network this was sent on. chainId is not identifying: a fork shares one. */
  networkId?: string;
  chainId: Hex;
  rpcUrl: string;
  from: Hex;
  /**
   * Absent only for a contract creation, which genuinely has no recipient. Everything that
   * reads this has to handle that rather than printing `undefined` at the user.
   */
  to?: Hex;
  kind: SendRecordKind;
  asset?: Hex;
  symbol: string;
  /** Display amount in whole units (or the item count for ERC-1155). */
  amount: string;
  tokenId?: string;
  /** The site that asked, for anything this wallet did on a connected dapp's behalf. */
  origin?: string;
  /** True when the transaction carries no `to` and therefore deploys code. */
  creation?: boolean;
  /**
   * Filled from the receipt for a direct creation. A contract made by a FACTORY does not set
   * this - the receipt's `contractAddress` is null there - and the wallet does not guess:
   * pulling the new address out of a factory's own event would need a project-specific ABI
   * this wallet deliberately does not carry. Absent means "not stated", never "none".
   */
  contractAddress?: Hex;
  hash?: Hex;
  status: 'signing' | 'pending' | 'confirmed' | 'failed';
  /**
   * The endpoint this record's status was last confirmed against, and whether that endpoint
   * has since said it does not know the transaction. Sends are recorded locally, so after an
   * endpoint switch a recorded transaction may genuinely not exist on the new chain - saying
   * "not found on this endpoint" is honest where leaving it "Confirmed" is not.
   */
  checkedRpcUrl?: string;
  notFound?: boolean;
  /**
   * Whether the user has actually looked at this record's outcome in Activity. Only the
   * toolbar badge reads it: a failure has to keep announcing itself until it has been seen,
   * or the badge clears itself and the failure is silent again.
   */
  seen?: boolean;
  error?: string;
  blockNumber?: number;
  gasUsed?: string;
  createdAt: number;
  updatedAt: number;
}

export function sendRecordLabel(record: SendRecord): string {
  if (record.kind === 'erc721') return `${record.symbol} #${record.tokenId}`;
  if (record.kind === 'erc1155') return `${record.amount} × ${record.symbol} #${record.tokenId}`;
  // A contract interaction is not a transfer, so it is not described as one. The native
  // amount is named only when it is actually non-zero - most calls move nothing, and
  // "0 ETH" reads as a transfer that failed rather than as a call that moved no coin.
  if (record.kind === 'contract') {
    const what = record.creation ? 'Contract deployment' : 'Contract call';
    return isZeroAmount(record.amount) ? what : `${what} · ${record.amount} ${record.symbol}`;
  }
  return `${record.amount} ${record.symbol}`;
}

function isZeroAmount(amount: string): boolean {
  return /^0(\.0*)?$/.test(amount.trim());
}

/**
 * The transaction fields a connected site asked for, read tolerantly. A malformed request
 * still has to produce a record: the user was shown an approval and pressed confirm, so
 * something happened and the wallet owes them a row about it either way.
 */
export function parseDappTransaction(input: unknown): { to?: Hex; value: bigint; data: Hex } {
  const tx = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const rawTo = tx.to;
  let to: Hex | undefined;
  if (rawTo !== undefined && rawTo !== null && String(rawTo) !== '') {
    try { to = getAddress(String(rawTo)) as Hex; } catch { to = undefined; }
  }
  let value = 0n;
  try { value = tx.value === undefined || tx.value === null ? 0n : BigInt(tx.value as string); } catch { value = 0n; }
  const data = ((tx.data ?? tx.input ?? '0x') as Hex);
  return { ...(to ? { to } : {}), value, data };
}

/**
 * The Activity record for a transaction a connected site asked this wallet to send, built
 * BEFORE it is signed so the row exists even if signing or broadcast then fails. A dapp
 * transaction that goes out unrecorded is indistinguishable from one that never went - which
 * is the whole defect this exists to close.
 *
 * `to` is left absent for a creation rather than filled with a placeholder, and the native
 * `value` is reported as the amount because that is the only quantity the wallet can state
 * without decoding a contract it does not know.
 */
export function dappSendRecord(input: {
  id: string;
  network: { id: string; chainId: Hex; rpcUrl: string; symbol: string };
  from: Hex;
  origin: string;
  request: unknown;
  now: number;
}): SendRecord {
  const { to, value, data } = parseDappTransaction(input.request);
  // What this actually is, decided from the transaction itself rather than from who asked:
  // no recipient deploys code, a recipient with no calldata moves coin and nothing else, and
  // only a recipient WITH calldata is a contract call. Calling a bare value transfer a
  // "contract call" because a site initiated it would be describing the request, not the
  // transaction.
  const empty = data === undefined || data === '0x' || data === '0x0';
  const kind: SendRecordKind = to && empty ? 'native' : 'contract';
  return {
    id: input.id,
    networkId: input.network.id,
    chainId: input.network.chainId,
    rpcUrl: input.network.rpcUrl,
    from: input.from,
    ...(to ? { to } : {}),
    kind,
    symbol: input.network.symbol,
    amount: formatUnits(value, 18),
    origin: input.origin,
    ...(to ? {} : { creation: true }),
    status: 'signing',
    createdAt: input.now,
    updatedAt: input.now,
  };
}

// --- what happened to a send, for the screen that watched it go --------------

/**
 * How long the service worker follows a broadcast transaction before it stops. Mirrors
 * `SEND_RECEIPT_TIMEOUT_MS` in the worker; kept here because `describeSendOutcome` is pure and
 * has to decide, without asking the worker, when "still waiting" has become "we cannot tell".
 */
export const SEND_FOLLOW_MS = 180_000;

/**
 * A record whose heartbeat is older than this, with no live watcher, means the worker stopped
 * updating it - MV3 evicted it mid-wait. `watchSend` beats every second, so this is generous.
 */
export const SEND_STALE_MS = 20_000;

/**
 * A record stuck at `signing` this long has lost its worker between the record being written
 * and a hash existing. Deliberately much longer than `SEND_STALE_MS`: signing is not a
 * heartbeat loop, it is up to three sequential RPC calls (nonce, gas, fee) each of which
 * `rpcRequest` allows 30 seconds, so a slow-but-alive endpoint must not be called dead.
 */
export const SEND_SIGNING_STALE_MS = 120_000;

/** How long after Confirm a record may legitimately not exist yet: the worker is still writing it. */
export const SEND_RECORD_GRACE_MS = 20_000;

/**
 * Three outcomes and an in-flight state, never a fourth and never nothing.
 *
 * `unknown` is a real answer, not a blank: it is what the wallet says when it can no longer
 * follow a transaction it has already broadcast. It must never be shown as `failed` - a
 * transaction the wallet lost track of may well be mining right now, and telling the user it
 * failed invites them to send it a second time. That is the exact mistake this screen exists
 * to prevent.
 */
export type SendOutcomeState = 'sending' | 'confirmed' | 'failed' | 'unknown';

export interface SendOutcome {
  state: SendOutcomeState;
  /** Heading. Short, and never says "sent" for something that has only been broadcast. */
  label: string;
  /** One sentence stating exactly what is known, and what is not. */
  detail: string;
  /** Whether the answer can still change, and therefore whether the screen keeps polling. */
  live: boolean;
  /**
   * Present from the instant a hash exists, in EVERY state including `unknown` - the hash is
   * the one thing that lets a user find out for themselves when the wallet cannot.
   */
  hash?: Hex;
  /** Node-supplied text on `failed`. Attacker-influenced: escape it before rendering. */
  error?: string;
}

/**
 * What to tell the user about a send, from what is actually known about it.
 *
 * Pure so it can be tested without a browser, and shared rather than re-derived: the approval
 * window is the only surface that watches a transaction from the moment it is signed, and
 * getting this mapping wrong is precisely how a broadcast reads as a confirmation.
 */
export function describeSendOutcome(record: SendRecord | null | undefined, context: {
  now: number;
  /** When the user pressed Confirm. A record does not exist for a moment after that. */
  confirmedAt: number;
  /** Whether the worker currently holds a live receipt watcher for this record. */
  watching: boolean;
  /** The worker's last failure while reading the receipt, if its latest attempt failed. */
  watchError?: string;
  /** Set when the worker itself could not be reached, so nothing at all could be read. */
  unreachable?: boolean;
  /** The last hash this screen saw, so a record that vanishes still shows something usable. */
  lastHash?: Hex;
}): SendOutcome {
  const { now, confirmedAt, watching, watchError, unreachable, lastHash } = context;
  const hash = record?.hash ?? lastHash;
  const withHash = hash ? { hash } : {};

  // Nothing could be read at all. Not a failure: the transaction is not in this window.
  if (unreachable) {
    return {
      state: 'unknown',
      label: 'Could not check',
      detail: 'United Starship could not reach its own background service to ask what happened. The transaction was not cancelled by this - whatever was broadcast is still on the network.',
      live: false,
      ...withHash,
    };
  }

  if (!record) {
    // The worker writes the record before it signs, so within the grace window "not there yet"
    // means "being written", not "lost".
    if (now - confirmedAt < SEND_RECORD_GRACE_MS) {
      return { state: 'sending', label: 'Sending', detail: 'Signing the transaction and handing it to the endpoint.', live: true, ...withHash };
    }
    return {
      state: 'unknown',
      label: 'Could not tell',
      detail: 'United Starship has no record of this transaction, so it cannot say whether it was broadcast. Check the account on a block explorer before sending it again.',
      live: false,
      ...withHash,
    };
  }

  // The endpoint in use has disowned the transaction. Recorded locally, so this is possible
  // after an endpoint switch and is genuinely "cannot tell", not "failed".
  if (record.notFound) {
    return {
      state: 'unknown',
      label: 'Could not tell',
      detail: 'The endpoint now selected does not know this transaction. It was broadcast from this wallet, but the chain currently selected has no record of it.',
      live: false,
      ...withHash,
    };
  }

  if (record.status === 'failed') {
    return {
      state: 'failed',
      label: 'Failed',
      detail: 'This transaction did not go through.',
      live: false,
      ...withHash,
      ...(record.error ? { error: record.error } : {}),
    };
  }

  if (record.status === 'confirmed') {
    return {
      state: 'confirmed',
      label: 'Confirmed',
      detail: record.blockNumber
        ? `Included in block ${record.blockNumber.toLocaleString()} and it did not revert.`
        : 'Mined, and it did not revert.',
      live: false,
      ...withHash,
    };
  }

  if (record.status === 'signing') {
    // No hash was ever recorded. If the worker has also stopped touching the record, the
    // wallet cannot say whether anything reached the network - which is exactly what it says.
    if (now - record.updatedAt > SEND_SIGNING_STALE_MS) {
      return {
        state: 'unknown',
        label: 'Could not tell',
        detail: 'United Starship stopped following this transaction before it recorded a hash, so it cannot say whether it was ever broadcast. Check the account on a block explorer before sending it again.',
        live: false,
        ...withHash,
      };
    }
    return { state: 'sending', label: 'Sending', detail: 'Signing the transaction and handing it to the endpoint.', live: true, ...withHash };
  }

  // Broadcast, not mined. The two must never read the same: a hash proves the endpoint
  // accepted the transaction and nothing more.
  //
  // When this becomes "cannot tell" rather than "still waiting" is a distinction worth being
  // exact about. A transaction that simply has not been mined yet is NOT lost - the wallet is
  // still successfully asking and the endpoint is still answering "not yet", which is a real
  // answer. What makes it unknown is losing the ability to ask at all: the endpoint stopped
  // answering (`watchError`), or the watcher is gone and its heartbeat has gone cold. Either
  // one only becomes terminal once the follow window has run out.
  const lostWatcher = !watching && now - record.updatedAt > SEND_STALE_MS;
  const gaveUp = now - record.createdAt > SEND_FOLLOW_MS;
  if (gaveUp && (watchError !== undefined || lostWatcher)) {
    return {
      state: 'unknown',
      label: 'Could not tell',
      detail: watchError
        ? `United Starship followed this for ${Math.round(SEND_FOLLOW_MS / 60_000)} minutes and never got a receipt. The last check of the endpoint failed: ${watchError}`
        : `United Starship followed this for ${Math.round(SEND_FOLLOW_MS / 60_000)} minutes and the endpoint never returned a receipt. It was broadcast; whether it has been mined is not something this wallet can currently establish.`,
      live: false,
      ...withHash,
    };
  }
  return {
    state: 'sending',
    label: 'Broadcast · waiting to be mined',
    detail: watchError
      ? `The endpoint accepted this transaction. It has not been mined yet, and the last check failed: ${watchError}`
      : 'The endpoint accepted this transaction. It has not been mined yet - a hash means broadcast, not confirmed.',
    live: true,
    ...withHash,
  };
}

/** `https://explorer/tx/0x…`, only when the network actually declares an explorer. */
export function explorerTxUrl(explorer: string | undefined, hash: Hex): string | undefined {
  if (!explorer) return undefined;
  try {
    const base = new URL(explorer);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return undefined;
    return `${base.href.replace(/\/$/, '')}/tx/${hash}`;
  } catch {
    return undefined;
  }
}
