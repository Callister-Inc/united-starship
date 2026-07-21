import type { Hex } from './shared';
import {
  decryptPrivateKey,
  encryptPrivateKey,
  keyAddress,
  signPersonalMessage,
  signTransaction,
  signTypedData,
  type EncryptedVault,
} from './keyring';

let unlockedKey: Hex | null = null;

async function importKey(privateKeyInput: string, passphrase: string): Promise<Hex> {
  const vault = await encryptPrivateKey(privateKeyInput, passphrase);
  await chrome.storage.local.set({ keyringVault: vault });
  unlockedKey = await decryptPrivateKey(vault, passphrase);
  return vault.address;
}

async function unlock(passphrase: string): Promise<Hex> {
  const { keyringVault } = await chrome.storage.local.get('keyringVault') as { keyringVault?: EncryptedVault };
  if (!keyringVault) throw new Error('No key has been imported');
  unlockedKey = await decryptPrivateKey(keyringVault, passphrase);
  return keyAddress(unlockedKey);
}

function privateKey() {
  if (!unlockedKey) throw new Error('Wallet is locked');
  return unlockedKey;
}

function reviveTransaction(input: Record<string, unknown>): Record<string, unknown> {
  const quantityFields = new Set(['gas', 'value', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas']);
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [
    key,
    quantityFields.has(key) && typeof value === 'string' ? BigInt(value) : value,
  ]));
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'OFFSCREEN') return false;
  void (async () => {
    switch (message.type) {
      case 'KEYRING_STATUS': {
        const { keyringVault } = await chrome.storage.local.get('keyringVault') as { keyringVault?: EncryptedVault };
        return { exists: Boolean(keyringVault), unlocked: Boolean(unlockedKey), address: keyringVault?.address ?? null };
      }
      case 'KEYRING_IMPORT': return { address: await importKey(message.privateKey, message.passphrase) };
      case 'KEYRING_UNLOCK': return { address: await unlock(message.passphrase) };
      case 'KEYRING_LOCK': unlockedKey = null; return { locked: true };
      case 'SIGN_TRANSACTION': return { raw: await signTransaction(privateKey(), reviveTransaction(message.transaction)) };
      case 'SIGN_MESSAGE': {
        const raw = message.data as Hex;
        return { signature: await signPersonalMessage(privateKey(), raw) };
      }
      case 'SIGN_TYPED_DATA': return { signature: await signTypedData(privateKey(), message.typedData) };
      default: throw new Error(`Unknown keyring request: ${message.type}`);
    }
  })().then((result) => sendResponse({ result })).catch((error: unknown) => {
    sendResponse({ error: error instanceof Error ? error.message : String(error) });
  });
  return true;
});
