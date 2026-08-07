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
  addSeedToSecret,
  assertValidMnemonic,
  deriveKey,
  generateSeedPhrase,
  isValidMnemonic,
  keyAddress,
  mnemonicAddress,
  mnemonicPrivateKey,
  nextHdIndex,
  normalizeMnemonic,
  openVault,
  resolveAccounts,
  sealVault,
  signPersonalMessage,
  signTransaction,
  signTypedData,
  type LegacyVault,
  type VaultSecret,
} from '../src/keyring';

// Anvil's default deterministic mnemonic and its first derived account.
const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';
const ANVIL_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex;
const ANVIL_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Hex;
const ANVIL_ADDRESS_1 = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Hex;

describe('mnemonics and HD derivation', () => {
  it('generates valid 12- and 24-word phrases', () => {
    const twelve = generateSeedPhrase(12);
    const twentyFour = generateSeedPhrase(24);
    expect(twelve.split(' ')).toHaveLength(12);
    expect(twentyFour.split(' ')).toHaveLength(24);
    expect(isValidMnemonic(twelve)).toBe(true);
    expect(isValidMnemonic(twentyFour)).toBe(true);
  });

  it('rejects bad-checksum and non-wordlist phrases (viem alone would silently derive a wrong wallet)', () => {
    expect(isValidMnemonic(ANVIL_MNEMONIC)).toBe(true);
    // valid wordlist words but wrong BIP-39 checksum
    expect(isValidMnemonic('test test test test test test test test test test test zoo')).toBe(false);
    // a non-wordlist word
    expect(isValidMnemonic('test test test test test test test test test test test zzzz')).toBe(false);
    expect(() => assertValidMnemonic('not a real seed phrase at all here friend')).toThrow(/not valid/);
  });

  it('normalizes whitespace and case before validating', () => {
    expect(normalizeMnemonic('  Test   TEST\ttest\n' + 'test test test test test test test test junk ')).toBe(ANVIL_MNEMONIC);
    expect(isValidMnemonic('  TEST test test test test test test test test test test JUNK ')).toBe(true);
  });

  it('derives the standard m/44\'/60\'/0\'/0/index path (matches Anvil)', () => {
    expect(mnemonicAddress(ANVIL_MNEMONIC, 0)).toBe(ANVIL_ADDRESS);
    expect(mnemonicAddress(ANVIL_MNEMONIC, 1)).toBe(ANVIL_ADDRESS_1);
    expect(keyAddress(mnemonicPrivateKey(ANVIL_MNEMONIC, 0))).toBe(ANVIL_ADDRESS);
    expect(mnemonicPrivateKey(ANVIL_MNEMONIC, 0)).toBe(ANVIL_PRIVATE_KEY);
  });
});

describe('vault sealing and account resolution', () => {
  it('seals and reopens a v2 vault, and rejects the wrong passphrase', async () => {
    const secret: VaultSecret = { mnemonic: ANVIL_MNEMONIC, hdIndices: [0, 1], importedKeys: [] };
    const { vault } = await sealVault(secret, 'correct horse battery');
    expect(vault.version).toBe(2);
    expect(vault.ciphertext).not.toContain('junk');
    const opened = await openVault(vault, 'correct horse battery');
    expect(opened.secret.mnemonic).toBe(ANVIL_MNEMONIC);
    expect(opened.secret.hdIndices).toEqual([0, 1]);
    await expect(openVault(vault, 'wrong passphrase')).rejects.toThrow('Wrong passphrase');
  });

  it('resolves HD + imported accounts to addresses and signing keys', () => {
    const secret: VaultSecret = {
      mnemonic: ANVIL_MNEMONIC,
      hdIndices: [0, 1],
      // Anvil account #2's key - a distinct standalone account alongside the HD accounts
      importedKeys: ['0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a' as Hex],
    };
    const { descriptors, keys } = resolveAccounts(secret);
    expect(descriptors).toHaveLength(3);
    expect(descriptors.map((d) => d.type)).toEqual(['hd', 'hd', 'imported']);
    expect(descriptors.map((d) => d.address)).toEqual([
      ANVIL_ADDRESS,
      ANVIL_ADDRESS_1,
      '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
    ]);
    expect(keys.get(ANVIL_ADDRESS.toLowerCase())).toBe(ANVIL_PRIVATE_KEY);
    expect(keys.size).toBe(3);
  });

  it('requires a passphrase of at least 8 characters', async () => {
    await expect(sealVault({ mnemonic: null, hdIndices: [], importedKeys: [ANVIL_PRIVATE_KEY] }, 'short')).rejects.toThrow(/at least 8/);
  });
});

describe('HD index allocation', () => {
  it('derives sequential indices 0, 1, 2 as accounts are added', () => {
    expect(nextHdIndex([])).toBe(0);
    expect(nextHdIndex([0])).toBe(1);
    expect(nextHdIndex([0, 1])).toBe(2);
  });

  it('re-fills the lowest gap after a removal, so no derived address is ever stranded', () => {
    // remove index 1 from [0, 1, 2]: the next add must re-derive index 1 (same address,
    // same funds), not jump to 3 and leave index 1's address unreachable forever
    expect(nextHdIndex([0, 2])).toBe(1);
    expect(nextHdIndex([1, 2])).toBe(0);
    expect(nextHdIndex([2, 0, 1])).toBe(3); // order does not matter
  });
});

describe('adding a seed to a legacy key-only wallet', () => {
  // Anvil account #2's key - a standalone account unrelated to the seed's index 0.
  const OTHER_KEY = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a' as Hex;
  const OTHER_ADDRESS = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
  const keyOnly: VaultSecret = { mnemonic: null, hdIndices: [], importedKeys: [OTHER_KEY] };

  it('adopts the phrase, derives index 0, and keeps the imported key untouched', () => {
    const augmented = addSeedToSecret(keyOnly, ANVIL_MNEMONIC);
    expect(augmented).toEqual({ mnemonic: ANVIL_MNEMONIC, hdIndices: [0], importedKeys: [OTHER_KEY] });
    const { descriptors, keys } = resolveAccounts(augmented);
    expect(descriptors).toEqual([
      { type: 'hd', index: 0, address: ANVIL_ADDRESS },
      { type: 'imported', address: OTHER_ADDRESS },
    ]);
    expect(keys.get(ANVIL_ADDRESS.toLowerCase())).toBe(ANVIL_PRIVATE_KEY);
  });

  it('folds an imported key that IS the seed\'s index-0 key into the HD account (no duplicate rows)', () => {
    // The realistic dev case: Anvil key #0 was imported, then the Anvil mnemonic is added.
    const augmented = addSeedToSecret({ mnemonic: null, hdIndices: [], importedKeys: [ANVIL_PRIVATE_KEY] }, ANVIL_MNEMONIC);
    expect(augmented.importedKeys).toEqual([]);
    expect(resolveAccounts(augmented).descriptors).toEqual([{ type: 'hd', index: 0, address: ANVIL_ADDRESS }]);
  });

  it('validates the phrase and refuses to replace an existing seed', () => {
    expect(() => addSeedToSecret(keyOnly, 'test test test test test test test test test test test zoo')).toThrow(/not valid/);
    const seeded: VaultSecret = { mnemonic: ANVIL_MNEMONIC, hdIndices: [0], importedKeys: [] };
    expect(() => addSeedToSecret(seeded, generateSeedPhrase(12))).toThrow(/already has/);
  });

  it('round-trips through the vault envelope (the same reseal path the offscreen keyring uses)', async () => {
    const { vault } = await sealVault(keyOnly, 'legacy-passphrase');
    const opened = await openVault(vault, 'legacy-passphrase');
    expect(opened.secret.mnemonic).toBeNull();
    const augmented = addSeedToSecret(opened.secret, ANVIL_MNEMONIC);
    const resealed = await sealVault(augmented, 'legacy-passphrase');
    const reopened = await openVault(resealed.vault, 'legacy-passphrase');
    expect(reopened.secret).toEqual(augmented);
  });
});

describe('legacy v1 vault migration', () => {
  // Reconstruct a real v1 single-key vault to prove migrate-on-unlock,
  // so an install created by PR #2 does not crash on the captain's next unlock.
  async function makeLegacyVault(privateKey: Hex, passphrase: string): Promise<LegacyVault> {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(privateKey));
    const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    return { version: 1, address: ANVIL_ADDRESS, salt: b64(salt), iv: b64(iv), ciphertext: b64(new Uint8Array(ciphertext)) };
  }

  it('migrates a v1 single-key vault into a v2 imported account', async () => {
    const legacy = await makeLegacyVault(ANVIL_PRIVATE_KEY, 'legacy-passphrase');
    const opened = await openVault(legacy, 'legacy-passphrase');
    expect(opened.migrated).toBe(true);
    expect(opened.vault.version).toBe(2);
    expect(opened.secret).toEqual({ mnemonic: null, hdIndices: [], importedKeys: [ANVIL_PRIVATE_KEY] });
    const { descriptors } = resolveAccounts(opened.secret);
    expect(descriptors).toEqual([{ type: 'imported', address: ANVIL_ADDRESS }]);
    // the migrated v2 vault reopens under the same passphrase
    await expect(openVault(opened.vault, 'legacy-passphrase')).resolves.toMatchObject({ migrated: false });
    await expect(openVault(legacy, 'nope')).rejects.toThrow('Wrong passphrase');
  });
});

describe('signing (unchanged crypto core)', () => {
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
    const data = stringToHex('United Starship Anvil smoke test');
    const signature = await signPersonalMessage(ANVIL_PRIVATE_KEY, data);
    await expect(recoverMessageAddress({ message: { raw: data }, signature })).resolves.toBe(ANVIL_ADDRESS);
  });

  it('signs eth_signTypedData_v4 data derived from the seed and recovers the account', async () => {
    const privateKey = mnemonicPrivateKey(ANVIL_MNEMONIC, 0);
    const typedData = {
      domain: { name: 'United Starship', version: '1', chainId: 31337, verifyingContract: '0x000000000000000000000000000000000000dEaD' },
      types: { ForkAction: [{ name: 'method', type: 'string' }, { name: 'amount', type: 'uint256' }] },
      primaryType: 'ForkAction',
      message: { method: 'anvil_setBalance', amount: 10n ** 18n },
    } as const;
    const signature = await signTypedData(privateKey, typedData);
    await expect(recoverTypedDataAddress({ ...typedData, signature })).resolves.toBe(ANVIL_ADDRESS);
  });
});
