import { decodeAbiParameters, formatUnits, getAddress, hexToBytes, isHex, parseAbiParameters, toFunctionSelector, type Hex } from 'viem';
import { isUnlimitedAmount } from './approvals';

// Local decoding for the review screens. Everything here runs on the bytes in front of it:
// no ABI is fetched, no signature-lookup service is called, no remote decoder is consulted.
// A selector this file does not know stays raw hex, labelled as undecoded.
//
// The rule throughout: never present a decode we are not sure of. Where a selector is
// genuinely shared between standards - `approve(address,uint256)` and
// `transferFrom(address,address,uint256)` mean different things on an ERC-20 and an ERC-721 -
// the ambiguity is stated rather than resolved by guessing.

export interface DecodedParam {
  name: string;
  type: string;
  /** The raw decoded value, rendered as text. */
  value: string;
  /** A units-aware rendering, only when the asset's decimals are actually known. */
  display?: string;
}

export interface DecodedCall {
  selector: Hex;
  signature: string;
  method: string;
  /** Which standard(s) this signature belongs to. */
  standard: string;
  params: DecodedParam[];
  /** Set when the same selector means different things on different standards. */
  ambiguity?: string;
  /** Set when the call hands over an effectively unlimited allowance. */
  unlimited?: boolean;
}

/** What we know locally about the contract being called, if anything. */
export interface AssetHint {
  symbol?: string;
  decimals?: number;
  name?: string;
}

interface KnownFunction {
  signature: string;
  standard: string;
  names: string[];
  /** Index of a parameter that is an amount in the asset's own units. */
  amountIndex?: number;
  /** Index of a parameter that is a token ID (never scaled by decimals). */
  tokenIdIndex?: number;
  ambiguity?: string;
}

const AMBIGUOUS_APPROVE = 'ERC-20 and ERC-721 share this selector: the third value is an allowance on a token contract, or a token ID on a collection. Check which the contract is.';

const KNOWN_FUNCTIONS: KnownFunction[] = [
  // ERC-20
  { signature: 'transfer(address,uint256)', standard: 'ERC-20', names: ['to', 'amount'], amountIndex: 1 },
  { signature: 'approve(address,uint256)', standard: 'ERC-20 / ERC-721', names: ['spender', 'amount or token ID'], amountIndex: 1, ambiguity: AMBIGUOUS_APPROVE },
  { signature: 'transferFrom(address,address,uint256)', standard: 'ERC-20 / ERC-721', names: ['from', 'to', 'amount or token ID'], amountIndex: 2, ambiguity: AMBIGUOUS_APPROVE },
  { signature: 'increaseAllowance(address,uint256)', standard: 'ERC-20', names: ['spender', 'added value'], amountIndex: 1 },
  { signature: 'decreaseAllowance(address,uint256)', standard: 'ERC-20', names: ['spender', 'subtracted value'], amountIndex: 1 },
  // ERC-721
  { signature: 'safeTransferFrom(address,address,uint256)', standard: 'ERC-721', names: ['from', 'to', 'token ID'], tokenIdIndex: 2 },
  { signature: 'safeTransferFrom(address,address,uint256,bytes)', standard: 'ERC-721', names: ['from', 'to', 'token ID', 'data'], tokenIdIndex: 2 },
  { signature: 'setApprovalForAll(address,bool)', standard: 'ERC-721 / ERC-1155', names: ['operator', 'approved'] },
  // ERC-1155
  { signature: 'safeTransferFrom(address,address,uint256,uint256,bytes)', standard: 'ERC-1155', names: ['from', 'to', 'token ID', 'amount', 'data'], tokenIdIndex: 2 },
  { signature: 'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', standard: 'ERC-1155', names: ['from', 'to', 'token IDs', 'amounts', 'data'] },
  // WETH-style wrappers
  { signature: 'deposit()', standard: 'WETH', names: [] },
  { signature: 'withdraw(uint256)', standard: 'WETH', names: ['amount'], amountIndex: 0 },
  // Permit2 AllowanceTransfer
  { signature: 'approve(address,address,uint160,uint48)', standard: 'Permit2', names: ['token', 'spender', 'amount', 'expiration'], amountIndex: 2 },
];

/** signature -> its 4-byte selector, computed (never a hand-copied hash). */
const SELECTORS = new Map<string, KnownFunction>();
for (const entry of KNOWN_FUNCTIONS) SELECTORS.set(toFunctionSelector(entry.signature), entry);

function argumentTypes(signature: string): string {
  return signature.slice(signature.indexOf('(') + 1, signature.lastIndexOf(')'));
}

function renderValue(value: unknown, type: string): string {
  if (type === 'address') {
    try { return getAddress(String(value)); } catch { return String(value); }
  }
  if (type === 'bool') return value ? 'true' : 'false';
  if (type === 'bytes' || type.startsWith('bytes')) {
    const hex = String(value);
    const bytes = Math.max(0, (hex.length - 2) / 2);
    return hex.length > 74 ? `${hex.slice(0, 66)}… (${bytes} bytes)` : hex === '0x' ? '0x (empty)' : hex;
  }
  if (Array.isArray(value)) {
    const rendered = value.slice(0, 12).map((entry) => renderValue(entry, type.replace(/\[\d*\]$/, '')));
    return `[${rendered.join(', ')}${value.length > rendered.length ? `, … ${value.length} total` : ''}]`;
  }
  return String(value);
}

/**
 * Decode calldata against the small table of standard signatures above. Returns null for
 * anything not recognised or not cleanly decodable - the caller must then show raw hex and
 * say it is undecoded.
 */
export function decodeCalldata(data: string | undefined, hint: AssetHint = {}): DecodedCall | null {
  if (!data || !isHex(data) || data.length < 10) return null;
  const selector = data.slice(0, 10).toLowerCase() as Hex;
  const known = SELECTORS.get(selector);
  if (!known) return null;

  const types = argumentTypes(known.signature);
  let values: readonly unknown[];
  try {
    values = types === '' ? [] : decodeAbiParameters(parseAbiParameters(types), `0x${data.slice(10)}` as Hex);
  } catch {
    // The selector matched but the arguments do not decode: that is a mismatch, not a decode.
    return null;
  }

  const params: DecodedParam[] = values.map((value, index) => {
    const type = types.split(',')[index] ?? 'unknown';
    const param: DecodedParam = {
      name: known.names[index] ?? `arg${index}`,
      type,
      value: renderValue(value, type),
    };
    // Token IDs are counts, never scaled by decimals; only real amounts get a units display.
    if (index === known.amountIndex && typeof value === 'bigint' && hint.decimals !== undefined) {
      param.display = `${formatUnits(value, hint.decimals)}${hint.symbol ? ` ${hint.symbol}` : ''}`;
    }
    return param;
  });

  const call: DecodedCall = {
    selector,
    signature: known.signature,
    method: known.signature.slice(0, known.signature.indexOf('(')),
    standard: known.standard,
    params,
  };
  if (known.ambiguity) call.ambiguity = known.ambiguity;
  if (known.amountIndex !== undefined) {
    const amount = values[known.amountIndex];
    const bits = known.standard === 'Permit2' ? 160 : 256;
    if (typeof amount === 'bigint' && isUnlimitedAmount(amount, bits)) call.unlimited = true;
  }
  return call;
}

// --- personal_sign --------------------------------------------------------

// Written as escapes, never as literal bytes: a control character pasted into source is
// invisible in review and easy to mangle.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

export interface MessageView {
  encoding: 'utf-8' | 'hex';
  /** The readable message when the bytes are valid, printable UTF-8. */
  text?: string;
  hex: Hex;
  byteLength: number;
}

/**
 * Render a personal_sign payload as text when - and only when - the bytes are valid UTF-8
 * without control characters. Anything else stays hex: a message shown as text that is not
 * really text is a way to hide what is being signed.
 */
export function viewSignedMessage(data: string): MessageView {
  const hex = (isHex(data) ? data : '0x') as Hex;
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(hex);
  } catch {
    return { encoding: 'hex', hex, byteLength: 0 };
  }
  const view: MessageView = { encoding: 'hex', hex, byteLength: bytes.length };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Tab, newline and carriage return are ordinary text; every other C0/C1 control is not.
    if (!CONTROL_CHARS.test(text)) {
      view.encoding = 'utf-8';
      view.text = text;
    }
  } catch {
    // not valid UTF-8: leave it as hex
  }
  return view;
}

// --- eth_signTypedData_v4 -------------------------------------------------

export interface TypedField {
  path: string;
  type: string;
  value: string;
}

export interface TypedDataView {
  primaryType: string;
  domain: TypedField[];
  fields: TypedField[];
  /** True when the structure was too deep or too large to flatten in full. */
  truncated: boolean;
}

const MAX_TYPED_FIELDS = 80;
const MAX_TYPED_DEPTH = 6;

function flatten(value: unknown, path: string, type: string, out: TypedField[], depth: number): boolean {
  if (out.length >= MAX_TYPED_FIELDS || depth > MAX_TYPED_DEPTH) return true;
  if (Array.isArray(value)) {
    let truncated = false;
    value.slice(0, 12).forEach((entry, index) => {
      truncated = flatten(entry, `${path}[${index}]`, type, out, depth + 1) || truncated;
    });
    return truncated || value.length > 12;
  }
  if (value && typeof value === 'object') {
    let truncated = false;
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      truncated = flatten(nested, path ? `${path}.${key}` : key, type, out, depth + 1) || truncated;
    }
    return truncated;
  }
  out.push({ path, type, value: value === undefined || value === null ? '' : String(value) });
  return false;
}

/**
 * Flatten EIP-712 typed data into readable rows. Field types come from the payload's own
 * `types` map where they exist - they are never invented - and the raw JSON stays available
 * on the screen underneath.
 */
export function viewTypedData(input: unknown): TypedDataView | null {
  const payload = typeof input === 'string' ? safeParse(input) : input;
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const primaryType = typeof record.primaryType === 'string' ? record.primaryType : '';
  const types = (record.types ?? {}) as Record<string, { name: string; type: string }[] | undefined>;
  const typeOf = (typeName: string, field: string): string =>
    (Array.isArray(types[typeName]) ? types[typeName]!.find((entry) => entry?.name === field)?.type : undefined) ?? '';

  const domain: TypedField[] = [];
  if (record.domain && typeof record.domain === 'object') {
    for (const [key, value] of Object.entries(record.domain as Record<string, unknown>)) {
      domain.push({ path: key, type: typeOf('EIP712Domain', key), value: value === undefined || value === null ? '' : String(value) });
    }
  }

  const fields: TypedField[] = [];
  let truncated = false;
  if (record.message && typeof record.message === 'object') {
    for (const [key, value] of Object.entries(record.message as Record<string, unknown>)) {
      truncated = flatten(value, key, typeOf(primaryType, key), fields, 1) || truncated;
    }
  }
  if (!primaryType && !domain.length && !fields.length) return null;
  return { primaryType, domain, fields, truncated };
}

function safeParse(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}
