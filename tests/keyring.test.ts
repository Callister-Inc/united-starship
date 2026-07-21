import {
  parseTransaction,
  recoverMessageAddress,
  recoverTransactionAddress,
  recoverTypedDataAddress,
  stringToHex,
  type Hex,
  type TransactionSerialized,
} from 'viem';
import { describe, expect, it } from 'vitest';
import {
  decryptPrivateKey,
  encryptPrivateKey,
  keyAddress,
  signPersonalMessage,
  signTransaction,
  signTypedData,
} from '../src/keyring';

// Anvil's first deterministic account for the default "test ... junk" mnemonic.
const ANVIL_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex;
const ANVIL_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Hex;

describe('offscreen keyring core', () => {
  it('encrypts at rest with AES-GCM and decrypts only with the passphrase', async () => {
    const vault = await encryptPrivateKey(ANVIL_PRIVATE_KEY, 'anvil-only-passphrase');
    expect(vault.address).toBe(ANVIL_ADDRESS);
    expect(vault.ciphertext).not.toContain(ANVIL_PRIVATE_KEY.slice(2));
    await expect(decryptPrivateKey(vault, 'anvil-only-passphrase')).resolves.toBe(ANVIL_PRIVATE_KEY);
    await expect(decryptPrivateKey(vault, 'wrong-passphrase')).rejects.toThrow('Wrong passphrase');
  });

  it('derives Anvil deterministic account zero', () => {
    expect(keyAddress(ANVIL_PRIVATE_KEY)).toBe(ANVIL_ADDRESS);
  });

  it('signs and recovers an EIP-1559 transaction for Anvil', async () => {
    const raw = await signTransaction(ANVIL_PRIVATE_KEY, {
      chainId: 31337,
      nonce: 0,
      gas: 21_000n,
      to: '0x000000000000000000000000000000000000dEaD',
      value: 1n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      type: 'eip1559',
    });
    expect(parseTransaction(raw)).toMatchObject({ type: 'eip1559', chainId: 31337, nonce: 0, value: 1n });
    await expect(recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized })).resolves.toBe(ANVIL_ADDRESS);
  });

  it('signs and recovers a legacy EIP-155 transaction for Anvil', async () => {
    const raw = await signTransaction(ANVIL_PRIVATE_KEY, {
      chainId: 31337,
      nonce: 1,
      gas: 21_000n,
      to: '0x000000000000000000000000000000000000dEaD',
      value: 2n,
      gasPrice: 1_000_000_000n,
      type: 'legacy',
    });
    expect(parseTransaction(raw)).toMatchObject({ type: 'legacy', chainId: 31337, nonce: 1, value: 2n });
    await expect(recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized })).resolves.toBe(ANVIL_ADDRESS);
  });

  it('signs personal_sign bytes and recovers the Anvil account', async () => {
    const data = stringToHex('UnSafe Wallet Anvil smoke test');
    const signature = await signPersonalMessage(ANVIL_PRIVATE_KEY, data);
    await expect(recoverMessageAddress({ message: { raw: data }, signature })).resolves.toBe(ANVIL_ADDRESS);
  });

  it('signs eth_signTypedData_v4 data and recovers the Anvil account', async () => {
    const typedData = {
      domain: {
        name: 'UnSafe Wallet',
        version: '1',
        chainId: 31337,
        verifyingContract: '0x000000000000000000000000000000000000dEaD',
      },
      types: {
        ForkAction: [
          { name: 'method', type: 'string' },
          { name: 'amount', type: 'uint256' },
        ],
      },
      primaryType: 'ForkAction',
      message: { method: 'anvil_setBalance', amount: 10n ** 18n },
    } as const;
    const signature = await signTypedData(ANVIL_PRIVATE_KEY, typedData);
    await expect(recoverTypedDataAddress({ ...typedData, signature })).resolves.toBe(ANVIL_ADDRESS);
  });
});
