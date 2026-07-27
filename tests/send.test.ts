import { getAddress, parseUnits, toFunctionSelector, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  ZERO_ADDRESS,
  buildSendCall,
  erc1155TransferCall,
  erc20TransferCall,
  erc721TransferCall,
  explorerTxUrl,
  feeCeiling,
  formatAmount,
  formatFee,
  formatGasPrice,
  maxSendableNative,
  nativeTransferCall,
  normalizeAddress,
  normalizeRecipient,
  parseAmount,
  parseTokenCount,
  parseTokenId,
  sendRecordLabel,
  type SendRecord,
} from '../src/send';

const OWNER = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
const RECIPIENT = getAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
const TOKEN = getAddress('0x5FbDB2315678afecb367f032d93F642f64180aa3');

describe('normalizeAddress', () => {
  it('accepts an all-lowercase address and returns it checksummed', () => {
    expect(normalizeAddress(RECIPIENT.toLowerCase())).toBe(RECIPIENT);
  });

  it('accepts a correctly checksummed address', () => {
    expect(normalizeAddress(RECIPIENT)).toBe(RECIPIENT);
  });

  it('rejects a mixed-case address whose EIP-55 checksum does not match', () => {
    // One character case-flipped from RECIPIENT (the leading `C` is now `c`). viem's
    // getAddress silently re-checksums this rather than throwing, so it would sail through
    // unnoticed - which is precisely the typo the explicit check exists to catch.
    const typo = '0x70997970c51812dc3A010C7d01b50e0d17dc79C8';
    expect(typo).not.toBe(RECIPIENT);
    expect(typo.toLowerCase()).toBe(RECIPIENT.toLowerCase());
    expect(getAddress(typo)).toBe(RECIPIENT); // viem does not object
    expect(() => normalizeAddress(typo)).toThrow(/checksum/i);
  });

  it('trims surrounding whitespace from a paste', () => {
    expect(normalizeAddress(`  ${RECIPIENT}\n`)).toBe(RECIPIENT);
  });

  it('rejects anything that is not a 20-byte hex address', () => {
    expect(() => normalizeAddress('')).toThrow(/enter/i);
    expect(() => normalizeAddress('0x1234')).toThrow(/20-byte/);
    expect(() => normalizeAddress(`${RECIPIENT}00`)).toThrow(/20-byte/);
    expect(() => normalizeAddress('not an address')).toThrow(/20-byte/);
  });

  it('refuses names rather than pretending to resolve them', () => {
    expect(() => normalizeAddress('vitalik.eth')).toThrow(/not resolved/i);
  });
});

describe('normalizeRecipient', () => {
  it('warns, but does not block, on the zero address', () => {
    const checked = normalizeRecipient(ZERO_ADDRESS);
    expect(checked.address).toBe(ZERO_ADDRESS);
    expect(checked.warnings.join(' ')).toMatch(/burned/i);
  });

  it('warns on a send to the sending account itself', () => {
    expect(normalizeRecipient(OWNER, OWNER).warnings.join(' ')).toMatch(/sending account/i);
  });

  it('has nothing to say about an ordinary recipient', () => {
    expect(normalizeRecipient(RECIPIENT, OWNER).warnings).toEqual([]);
  });
});

describe('parseAmount', () => {
  it('scales by the asset decimals with no float in the path', () => {
    expect(parseAmount('1', 18)).toBe(10n ** 18n);
    expect(parseAmount('0.25', 18)).toBe(parseUnits('0.25', 18));
    expect(parseAmount('1234.567891', 6)).toBe(1_234_567_891n);
  });

  it('keeps full precision on a value a float would round', () => {
    // 0.1 + 0.2 territory: the string path must land on the exact base units.
    expect(parseAmount('0.300000000000000004', 18)).toBe(300000000000000004n);
    expect(parseAmount('123456789.123456789012345678', 18)).toBe(123456789123456789012345678n);
  });

  it('rejects more decimal places than the asset can hold, instead of rounding', () => {
    // viem's parseUnits rounds 1.1234567 at 6 decimals to 1.123457 - silently changing the
    // amount someone typed. Rejecting it is the whole point of this guard.
    expect(parseUnits('1.1234567', 6)).toBe(1_123_457n);
    expect(() => parseAmount('1.1234567', 6)).toThrow(/6 decimal places/);
  });

  it('rejects a whole-number-only asset given a fraction', () => {
    expect(() => parseAmount('1.5', 0)).toThrow(/no decimals/i);
  });

  it('rejects thousands separators, exponents and negatives', () => {
    for (const bad of ['1,000', '1e18', '-1', '0x10', '1.2.3', '', '  ', 'abc', '.5', '1.']) {
      expect(() => parseAmount(bad, 18), bad).toThrow();
    }
  });

  it('accepts zero', () => {
    expect(parseAmount('0', 18)).toBe(0n);
  });
});

describe('parseTokenCount / parseTokenId', () => {
  it('takes whole numbers only', () => {
    expect(parseTokenCount('3')).toBe(3n);
    expect(() => parseTokenCount('1.5')).toThrow();
    expect(() => parseTokenCount('0')).toThrow(/at least one/i);
  });

  it('normalises a token id and rejects non-numeric ones', () => {
    expect(parseTokenId('007')).toBe('7');
    expect(parseTokenId('0')).toBe('0');
    expect(() => parseTokenId('0x1')).toThrow();
    expect(() => parseTokenId('')).toThrow();
  });

  it('carries a token id far beyond Number.MAX_SAFE_INTEGER intact', () => {
    const huge = (2n ** 200n).toString(10);
    expect(parseTokenId(huge)).toBe(huge);
  });
});

describe('transfer calldata', () => {
  it('builds a standard ERC-20 transfer(to, amount)', () => {
    const call = erc20TransferCall(TOKEN, RECIPIENT, 1_000_000n);
    expect(call.to).toBe(TOKEN);
    expect(call.value).toBe(0n);
    expect(call.data.slice(0, 10)).toBe(toFunctionSelector('transfer(address,uint256)'));
    expect(call.data.toLowerCase()).toContain(RECIPIENT.slice(2).toLowerCase());
  });

  it('uses distinct safeTransferFrom overloads for ERC-721 and ERC-1155', () => {
    const nft = erc721TransferCall(TOKEN, OWNER, RECIPIENT, 7n);
    const multi = erc1155TransferCall(TOKEN, OWNER, RECIPIENT, 7n, 2n);
    expect(nft.data.slice(0, 10)).toBe(toFunctionSelector('safeTransferFrom(address,address,uint256)'));
    expect(multi.data.slice(0, 10)).toBe(toFunctionSelector('safeTransferFrom(address,address,uint256,uint256,bytes)'));
    expect(nft.data.slice(0, 10)).not.toBe(multi.data.slice(0, 10));
  });

  it('sends the native coin as value with empty calldata', () => {
    const call = nativeTransferCall(RECIPIENT, 5n);
    expect(call).toMatchObject({ to: RECIPIENT, data: '0x', value: 5n });
  });

  it('dispatches every kind through buildSendCall', () => {
    expect(buildSendCall({ kind: 'native', to: RECIPIENT, amount: 1n }, OWNER).value).toBe(1n);
    expect(buildSendCall({ kind: 'erc20', to: RECIPIENT, asset: TOKEN, amount: 1n }, OWNER).to).toBe(TOKEN);
    expect(buildSendCall({ kind: 'erc721', to: RECIPIENT, asset: TOKEN, tokenId: '1' }, OWNER).to).toBe(TOKEN);
    expect(buildSendCall({ kind: 'erc1155', to: RECIPIENT, asset: TOKEN, tokenId: '1', amount: 2n }, OWNER).to).toBe(TOKEN);
  });

  it('refuses an NFT transfer with no token id, and a token transfer with no contract', () => {
    expect(() => buildSendCall({ kind: 'erc721', to: RECIPIENT, asset: TOKEN }, OWNER)).toThrow(/token ID/i);
    expect(() => buildSendCall({ kind: 'erc20', to: RECIPIENT, amount: 1n }, OWNER)).toThrow(/token/i);
  });

  it('refuses a negative amount', () => {
    expect(() => erc20TransferCall(TOKEN, RECIPIENT, -1n)).toThrow(/negative/i);
  });
});

describe('fees and Max', () => {
  it('budgets an EIP-1559 transaction at maxFeePerGas and a legacy one at gasPrice', () => {
    expect(feeCeiling(21_000n, 3_000_000_000n, undefined)).toBe(63_000_000_000_000n);
    expect(feeCeiling(21_000n, undefined, 1_000_000_000n)).toBe(21_000_000_000_000n);
    // maxFeePerGas wins when both are present: it is the real ceiling on what can be charged.
    expect(feeCeiling(21_000n, 3_000_000_000n, 1_000_000_000n)).toBe(63_000_000_000_000n);
  });

  it('leaves the whole fee ceiling behind when computing Max', () => {
    const balance = parseUnits('1', 18);
    const fee = feeCeiling(21_000n, 3_000_000_000n);
    expect(maxSendableNative(balance, fee)).toBe(balance - fee);
    // Sending the Max plus its fee must be payable out of the balance, or the node rejects it.
    expect(maxSendableNative(balance, fee) + fee).toBeLessThanOrEqual(balance);
  });

  it('clamps Max to zero rather than going negative when the fee exceeds the balance', () => {
    expect(maxSendableNative(1n, 100n)).toBe(0n);
    expect(maxSendableNative(0n, 100n)).toBe(0n);
  });

  it('formats amounts through formatUnits, never through a float', () => {
    expect(formatAmount(300000000000000004n, 18)).toBe('0.300000000000000004');
    expect(formatAmount(1_234_567_891n, 6)).toBe('1234.567891');
    expect(formatFee(63_000_000_000_000n, 'ETH')).toBe('0.000063 ETH');
  });

  it('shows a per-gas price in gwei, where it is actually legible', () => {
    // In whole coin units a 1.6 gwei tip renders as 0.0000000016 and rounds away to "0",
    // which is how a real fee estimate ends up reading as free.
    expect(formatFee(1_600_000_000n, 'ETH')).toBe('0 ETH');
    expect(formatGasPrice(1_600_000_000n)).toBe('1.6 gwei');
    expect(formatGasPrice(30_000_000_000n)).toBe('30 gwei');
    expect(formatGasPrice(100_000_000n)).toBe('0.1 gwei');
    expect(formatGasPrice(0n)).toBe('0 gwei');
    // A sub-milli-gwei price is below anything a chain charges, and reads as 0 - which is
    // honest at that magnitude, unlike a real 1.6 gwei tip disappearing.
    expect(formatGasPrice(1n)).toBe('0 gwei');
  });
});

describe('explorer links and labels', () => {
  it('produces a link only when the network declares an explorer', () => {
    const hash = '0xabc' as Hex;
    expect(explorerTxUrl(undefined, hash)).toBeUndefined();
    expect(explorerTxUrl('', hash)).toBeUndefined();
    expect(explorerTxUrl('not a url', hash)).toBeUndefined();
    expect(explorerTxUrl('javascript:alert(1)', hash)).toBeUndefined();
    expect(explorerTxUrl('https://etherscan.io', hash)).toBe('https://etherscan.io/tx/0xabc');
    expect(explorerTxUrl('https://etherscan.io/', hash)).toBe('https://etherscan.io/tx/0xabc');
  });

  it('labels a record by what it actually moves', () => {
    const base: SendRecord = {
      id: '1', chainId: '0x1', rpcUrl: 'http://localhost:8545', from: OWNER, to: RECIPIENT,
      kind: 'native', symbol: 'ETH', amount: '1.5', status: 'pending', createdAt: 0, updatedAt: 0,
    };
    expect(sendRecordLabel(base)).toBe('1.5 ETH');
    expect(sendRecordLabel({ ...base, kind: 'erc20', symbol: 'USDC', amount: '25' })).toBe('25 USDC');
    expect(sendRecordLabel({ ...base, kind: 'erc721', symbol: 'STAR', tokenId: '7' })).toBe('STAR #7');
    expect(sendRecordLabel({ ...base, kind: 'erc1155', symbol: 'ITEM', tokenId: '3', amount: '2' })).toBe('2 × ITEM #3');
  });
});
