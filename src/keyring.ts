import { hexToBytes, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export interface EncryptedVault {
  version: 1;
  address: Hex;
  salt: string;
  iv: string;
  ciphertext: string;
}

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const base64ToBytes = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: 310_000 },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function normalizePrivateKey(input: string): Hex {
  const key = input.trim().startsWith('0x') ? input.trim() : `0x${input.trim()}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('Private key must be exactly 32 bytes');
  privateKeyToAccount(key as Hex);
  return key as Hex;
}

export async function encryptPrivateKey(privateKeyInput: string, passphrase: string): Promise<EncryptedVault> {
  if (passphrase.length < 8) throw new Error('Use a passphrase of at least 8 characters');
  const privateKey = normalizePrivateKey(privateKeyInput);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(privateKey));
  return {
    version: 1,
    address: privateKeyToAccount(privateKey).address,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptPrivateKey(vault: EncryptedVault, passphrase: string): Promise<Hex> {
  const key = await deriveKey(passphrase, base64ToBytes(vault.salt));
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(vault.iv) },
      key,
      base64ToBytes(vault.ciphertext),
    );
  } catch {
    throw new Error('Wrong passphrase');
  }
  const privateKey = normalizePrivateKey(new TextDecoder().decode(plaintext));
  if (privateKeyToAccount(privateKey).address.toLowerCase() !== vault.address.toLowerCase()) throw new Error('Vault account mismatch');
  return privateKey;
}

export function keyAddress(privateKey: Hex): Hex {
  return privateKeyToAccount(privateKey).address;
}

export async function signTransaction(privateKey: Hex, transaction: Record<string, unknown>): Promise<Hex> {
  return privateKeyToAccount(privateKey).signTransaction(transaction as never);
}

export async function signPersonalMessage(privateKey: Hex, data: Hex): Promise<Hex> {
  return privateKeyToAccount(privateKey).signMessage({ message: { raw: hexToBytes(data) } });
}

export async function signTypedData(privateKey: Hex, typedData: Record<string, unknown>): Promise<Hex> {
  return privateKeyToAccount(privateKey).signTypedData(typedData as never);
}
