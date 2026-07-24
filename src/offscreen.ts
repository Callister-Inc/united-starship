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

// Offscreen documents expose only a restricted chrome API surface (chrome.runtime is
// present, the storage API is NOT), so this context never touches persistent storage.
// The service worker owns the encrypted vault and passes it in by message when needed;
// the decrypted private key lives only here, in ephemeral offscreen memory.
let unlockedKey: Hex | null = null;

async function importKey(privateKeyInput: string, passphrase: string): Promise<EncryptedVault> {
  const vault = await encryptPrivateKey(privateKeyInput, passphrase);
  unlockedKey = await decryptPrivateKey(vault, passphrase);
  return vault;
}

async function unlock(vault: EncryptedVault, passphrase: string): Promise<Hex> {
  unlockedKey = await decryptPrivateKey(vault, passphrase);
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
      case 'KEYRING_STATUS': return { unlocked: Boolean(unlockedKey) };
      case 'KEYRING_IMPORT': {
        const vault = await importKey(message.privateKey, message.passphrase);
        return { vault, address: vault.address };
      }
      case 'KEYRING_UNLOCK': return { address: await unlock(message.vault as EncryptedVault, message.passphrase) };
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
