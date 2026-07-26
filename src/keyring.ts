import { bytesToHex, hexToBytes, type Hex } from 'viem';
import { english, generateMnemonic, mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

// United Star Ship keyring: pure key/mnemonic crypto with no chrome/DOM dependency, so
// it can be unit-tested and reused by the offscreen document. All BIP-39/BIP-32/44
// work goes through viem (which wraps the audited @scure libraries); we never hand-roll
// derivation. HD accounts use the standard Ethereum path m/44'/60'/0'/0/index.

// The current on-disk vault: an AES-256-GCM envelope around the JSON secret below.
export interface EncryptedVault {
  version: 2;
  salt: string;
  iv: string;
  ciphertext: string;
}

// The legacy single-key vault (v1, shipped before the HD vault). Still decryptable so an existing
// install migrates its one imported key into the multi-account model on first unlock.
export interface LegacyVault {
  version: 1;
  address: Hex;
  salt: string;
  iv: string;
  ciphertext: string;
}

export type StoredVault = EncryptedVault | LegacyVault;

// The decrypted vault contents. Never persisted in the clear, never leaves the
// offscreen document except through explicit reveal-behind-passphrase requests.
export interface VaultSecret {
  mnemonic: string | null; // BIP-39 Secret Recovery Phrase; null for a key-only wallet
  hdIndices: number[];     // active HD address indices (m/44'/60'/0'/0/index)
  importedKeys: Hex[];     // standalone accounts imported by raw private key
}

// A public account descriptor: everything needed to list an account, no secrets.
export interface AccountDescriptor {
  type: 'hd' | 'imported';
  index?: number;
  address: Hex;
}

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const base64ToBytes = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

export async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: 310_000 },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

// --- mnemonics -----------------------------------------------------------

export function normalizeMnemonic(input: string): string {
  return input.trim().toLowerCase().replace(/\s+/g, ' ');
}

// 12 words (128-bit) by default, 24 words (256-bit) on request, like MetaMask.
export function generateSeedPhrase(wordCount: 12 | 24 = 12): string {
  return generateMnemonic(english, wordCount === 24 ? 256 : 128);
}

// BIP-39 checksum validation. viem's mnemonicToAccount does NOT verify the checksum -
// it will silently derive a *wrong* wallet from a typo'd phrase - so every imported
// seed must pass through here first.
export function isValidMnemonic(input: string): boolean {
  return validateMnemonic(normalizeMnemonic(input), wordlist);
}

export function assertValidMnemonic(input: string): string {
  const mnemonic = normalizeMnemonic(input);
  if (!isValidMnemonic(mnemonic)) throw new Error('That Secret Recovery Phrase is not valid. Check the words and their order.');
  return mnemonic;
}

export function mnemonicPrivateKey(mnemonic: string, index: number): Hex {
  const hdKey = mnemonicToAccount(mnemonic, { addressIndex: index }).getHdKey();
  if (!hdKey.privateKey) throw new Error('Could not derive account key');
  return bytesToHex(hdKey.privateKey);
}

export function mnemonicAddress(mnemonic: string, index: number): Hex {
  return mnemonicToAccount(mnemonic, { addressIndex: index }).address;
}

// --- private keys --------------------------------------------------------

export function normalizePrivateKey(input: string): Hex {
  const key = input.trim().startsWith('0x') ? input.trim() : `0x${input.trim()}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('Private key must be exactly 32 bytes');
  privateKeyToAccount(key as Hex);
  return key as Hex;
}

export function keyAddress(privateKey: Hex): Hex {
  return privateKeyToAccount(privateKey).address;
}

// --- vault envelope ------------------------------------------------------

export async function encryptSecret(secret: VaultSecret, key: CryptoKey, salt: Uint8Array): Promise<EncryptedVault> {
  const iv = crypto.getRandomValues(new Uint8Array(12)); // fresh IV every save; AES-GCM must never reuse one
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(secret)));
  return {
    version: 2,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptSecret(vault: EncryptedVault, key: CryptoKey): Promise<VaultSecret> {
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(vault.iv) }, key, base64ToBytes(vault.ciphertext));
  } catch {
    throw new Error('Wrong passphrase');
  }
  const secret = JSON.parse(new TextDecoder().decode(plaintext)) as VaultSecret;
  if (!secret || typeof secret !== 'object' || !Array.isArray(secret.hdIndices) || !Array.isArray(secret.importedKeys)) {
    throw new Error('Vault is corrupt');
  }
  return secret;
}

// Build a fresh vault from a secret under a new passphrase (also used to re-key on migration).
export async function sealVault(secret: VaultSecret, passphrase: string): Promise<{ vault: EncryptedVault; key: CryptoKey; salt: Uint8Array }> {
  if (passphrase.length < 8) throw new Error('Use a passphrase of at least 8 characters');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(passphrase, salt);
  const vault = await encryptSecret(secret, key, salt);
  return { vault, key, salt };
}

// Open an existing vault, transparently migrating a legacy v1 single-key vault to v2.
export async function openVault(
  stored: StoredVault,
  passphrase: string,
): Promise<{ secret: VaultSecret; key: CryptoKey; salt: Uint8Array; vault: EncryptedVault; migrated: boolean }> {
  if (stored.version === 1) {
    const legacyKey = await deriveKey(passphrase, base64ToBytes(stored.salt));
    let plaintext: ArrayBuffer;
    try {
      plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(stored.iv) }, legacyKey, base64ToBytes(stored.ciphertext));
    } catch {
      throw new Error('Wrong passphrase');
    }
    const privateKey = normalizePrivateKey(new TextDecoder().decode(plaintext));
    const secret: VaultSecret = { mnemonic: null, hdIndices: [], importedKeys: [privateKey] };
    const sealed = await sealVault(secret, passphrase); // re-key under a fresh v2 envelope
    return { secret, key: sealed.key, salt: sealed.salt, vault: sealed.vault, migrated: true };
  }
  const salt = base64ToBytes(stored.salt);
  const key = await deriveKey(passphrase, salt);
  const secret = await decryptSecret(stored, key);
  return { secret, key, salt, vault: stored, migrated: false };
}

// Resolve a secret to concrete accounts + their signing keys (address -> private key).
export function resolveAccounts(secret: VaultSecret): { descriptors: AccountDescriptor[]; keys: Map<string, Hex> } {
  const descriptors: AccountDescriptor[] = [];
  const keys = new Map<string, Hex>();
  if (secret.mnemonic) {
    for (const index of [...secret.hdIndices].sort((a, b) => a - b)) {
      const address = mnemonicAddress(secret.mnemonic, index);
      descriptors.push({ type: 'hd', index, address });
      keys.set(address.toLowerCase(), mnemonicPrivateKey(secret.mnemonic, index));
    }
  }
  for (const privateKey of secret.importedKeys) {
    const address = keyAddress(privateKey);
    descriptors.push({ type: 'imported', address });
    keys.set(address.toLowerCase(), privateKey);
  }
  return { descriptors, keys };
}

// --- signing -------------------------------------------------------------

export async function signTransaction(privateKey: Hex, transaction: Record<string, unknown>): Promise<Hex> {
  return privateKeyToAccount(privateKey).signTransaction(transaction as never);
}

export async function signPersonalMessage(privateKey: Hex, data: Hex): Promise<Hex> {
  return privateKeyToAccount(privateKey).signMessage({ message: { raw: hexToBytes(data) } });
}

export async function signTypedData(privateKey: Hex, typedData: Record<string, unknown>): Promise<Hex> {
  return privateKeyToAccount(privateKey).signTypedData(typedData as never);
}
