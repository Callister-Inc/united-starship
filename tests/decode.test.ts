import { encodeFunctionData, getAddress, maxUint256, stringToHex, toFunctionSelector, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeCalldata, viewSignedMessage, viewTypedData } from '../src/decode';

const SPENDER = getAddress('0xcccc000000000000000000000000000000000001');
const HOLDER = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
const RECIPIENT = getAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');

const abi = [
  { type: 'function', name: 'transfer', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'approve', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'setApprovalForAll', inputs: [{ type: 'address' }, { type: 'bool' }], outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'safeTransferFrom', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'safeBatchTransferFrom', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256[]' }, { type: 'uint256[]' }, { type: 'bytes' }], outputs: [], stateMutability: 'nonpayable' },
] as const;

describe('decodeCalldata', () => {
  it('decodes an ERC-20 transfer and scales the amount only when decimals are known', () => {
    const data = encodeFunctionData({ abi, functionName: 'transfer', args: [RECIPIENT, 250123456n] });
    const bare = decodeCalldata(data)!;
    expect(bare.method).toBe('transfer');
    expect(bare.standard).toBe('ERC-20');
    expect(bare.params.map((p) => p.value)).toEqual([RECIPIENT, '250123456']);
    expect(bare.params[1]?.display).toBeUndefined(); // decimals unknown: no invented units

    const withHint = decodeCalldata(data, { symbol: 'TUSD', decimals: 6 })!;
    expect(withHint.params[1]?.display).toBe('250.123456 TUSD');
  });

  it('flags an unlimited allowance', () => {
    const unlimited = decodeCalldata(encodeFunctionData({ abi, functionName: 'approve', args: [SPENDER, maxUint256] }))!;
    const modest = decodeCalldata(encodeFunctionData({ abi, functionName: 'approve', args: [SPENDER, 1000n] }))!;
    expect(unlimited.unlimited).toBe(true);
    expect(modest.unlimited).toBeUndefined();
  });

  it('states the ERC-20 / ERC-721 selector collision rather than guessing which it is', () => {
    // approve(address,uint256) is one selector meaning an allowance on a token and a token-id
    // approval on a collection. Picking one would be a fabricated decode.
    const call = decodeCalldata(encodeFunctionData({ abi, functionName: 'approve', args: [SPENDER, 7n] }))!;
    expect(call.standard).toBe('ERC-20 / ERC-721');
    expect(call.ambiguity).toMatch(/share this selector/i);
  });

  it('decodes setApprovalForAll, including the bool', () => {
    const call = decodeCalldata(encodeFunctionData({ abi, functionName: 'setApprovalForAll', args: [SPENDER, true] }))!;
    expect(call.params.map((p) => p.value)).toEqual([SPENDER, 'true']);
  });

  it('keeps ERC-721 token ids unscaled even when token decimals are supplied', () => {
    const call = decodeCalldata(
      encodeFunctionData({ abi, functionName: 'safeTransferFrom', args: [HOLDER, RECIPIENT, 7n] }),
      { symbol: 'STAR', decimals: 18 },
    )!;
    expect(call.standard).toBe('ERC-721');
    expect(call.params[2]?.value).toBe('7');
    expect(call.params[2]?.display).toBeUndefined();
  });

  it('decodes arrays in an ERC-1155 batch transfer', () => {
    const call = decodeCalldata(encodeFunctionData({
      abi, functionName: 'safeBatchTransferFrom', args: [HOLDER, RECIPIENT, [1n, 2n, 3n], [5n, 1n, 1n], '0x'],
    }))!;
    expect(call.standard).toBe('ERC-1155');
    expect(call.params[2]?.value).toBe('[1, 2, 3]');
    expect(call.params[4]?.value).toBe('0x (empty)');
  });

  it('returns null for anything it cannot decode with certainty', () => {
    expect(decodeCalldata(undefined)).toBeNull();
    expect(decodeCalldata('0x')).toBeNull();
    expect(decodeCalldata('0xdeadbeef')).toBeNull();          // unknown selector
    expect(decodeCalldata('not hex' as Hex)).toBeNull();
    // A known selector whose arguments do not decode is a mismatch, not a decode.
    expect(decodeCalldata(`${toFunctionSelector('transfer(address,uint256)')}00ff`)).toBeNull();
  });

  it('never claims a standard for a selector that is merely similar', () => {
    // transfer(address,uint256) vs transfer(address,uint256,bytes) are different selectors.
    expect(decodeCalldata(toFunctionSelector('transfer(address,uint256,bytes)'))).toBeNull();
  });
});

describe('viewSignedMessage', () => {
  it('shows a plain UTF-8 message as text', () => {
    const view = viewSignedMessage(stringToHex('Sign in to Example\nNonce: 12345'));
    expect(view.encoding).toBe('utf-8');
    expect(view.text).toBe('Sign in to Example\nNonce: 12345');
  });

  it('keeps non-text bytes as hex rather than dressing them up', () => {
    const view = viewSignedMessage('0xdeadbeef00ff');
    expect(view.encoding).toBe('hex');
    expect(view.text).toBeUndefined();
    expect(view.byteLength).toBe(6);
  });

  it('refuses to render control characters as text', () => {
    // Valid UTF-8, but full of control codes that could hide the real content on screen.
    const view = viewSignedMessage(stringToHex('visible\u0000\u001bhidden'));
    expect(view.encoding).toBe('hex');
  });

  it('accepts non-ASCII text', () => {
    const view = viewSignedMessage(stringToHex('Überweisung an José — 100 €'));
    expect(view.encoding).toBe('utf-8');
    expect(view.text).toBe('Überweisung an José — 100 €');
  });
});

describe('viewTypedData', () => {
  const permit = {
    types: {
      EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }],
      Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'deadline', type: 'uint256' }],
    },
    primaryType: 'Permit',
    domain: { name: 'Test USD', chainId: 31337, verifyingContract: SPENDER },
    message: { owner: HOLDER, spender: SPENDER, value: '1000000', deadline: '1893456000' },
  };

  it('renders the domain, primary type and message fields with their declared types', () => {
    const view = viewTypedData(permit)!;
    expect(view.primaryType).toBe('Permit');
    expect(view.domain.map((f) => `${f.path}=${f.value}`)).toEqual([`name=Test USD`, 'chainId=31337', `verifyingContract=${SPENDER}`]);
    expect(view.fields.find((f) => f.path === 'value')).toMatchObject({ type: 'uint256', value: '1000000' });
  });

  it('accepts the JSON-string form dapps often send', () => {
    expect(viewTypedData(JSON.stringify(permit))?.primaryType).toBe('Permit');
  });

  it('flattens nested structs into dotted paths', () => {
    const view = viewTypedData({
      primaryType: 'Order',
      types: { Order: [{ name: 'maker', type: 'Party' }] },
      domain: {},
      message: { maker: { wallet: HOLDER, tokens: [{ id: 1 }, { id: 2 }] } },
    })!;
    const paths = view.fields.map((f) => f.path);
    expect(paths).toContain('maker.wallet');
    expect(paths).toContain('maker.tokens[0].id');
  });

  it('bounds a hostile payload instead of rendering it whole', () => {
    const message: Record<string, unknown> = {};
    for (let i = 0; i < 500; i += 1) message[`field${i}`] = i;
    const view = viewTypedData({ primaryType: 'Big', types: {}, domain: {}, message })!;
    expect(view.fields.length).toBeLessThanOrEqual(80);
    expect(view.truncated).toBe(true);
  });

  it('returns null when there is nothing typed-data-shaped to show', () => {
    expect(viewTypedData(null)).toBeNull();
    expect(viewTypedData('not json')).toBeNull();
    expect(viewTypedData({})).toBeNull();
  });
});
