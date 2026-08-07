import type { Hex } from './shared';
import {
  addSeedToSecret,
  assertValidMnemonic,
  encryptSecret,
  generateSeedPhrase,
  keyAddress,
  mnemonicAddress,
  nextHdIndex,
  normalizePrivateKey,
  openVault,
  resolveAccounts,
  sealVault,
  signPersonalMessage,
  signTransaction,
  signTypedData,
  type AccountDescriptor,
  type EncryptedVault,
  type StoredVault,
  type VaultSecret,
} from './keyring';

// Offscreen documents expose only a restricted chrome API surface (chrome.runtime is
// present, the storage API is NOT), so this context never touches persistent storage.
// The service worker owns the encrypted vault and passes it in by message; the decrypted
// seed / private keys live only here, in ephemeral offscreen memory, and are discarded
// when the browser session ends.
interface Session {
  key: CryptoKey;        // non-extractable AES key; kept to re-seal the vault on account changes
  salt: Uint8Array;
  secret: VaultSecret;
  keys: Map<string, Hex>; // lower(address) -> private key, for signing
}
let session: Session | null = null;

function requireSession(): Session {
  if (!session) throw new Error('Wallet is locked');
  return session;
}

function open(secret: VaultSecret, key: CryptoKey, salt: Uint8Array): Session {
  session = { key, salt, secret, keys: resolveAccounts(secret).keys };
  return session;
}

function descriptorsOf(secret: VaultSecret): AccountDescriptor[] {
  return resolveAccounts(secret).descriptors;
}

// The common shape of every account-changing reply. `hasSeed` rides along so the service
// worker can persist "a Secret Recovery Phrase exists" as public metadata (it gates the
// Add-account and Reveal-phrase UI) without ever deriving it from account types - a wallet
// whose HD accounts were all removed still has its seed.
function keyringResult(secret: VaultSecret, vault: EncryptedVault, activeAddress?: Hex): Record<string, unknown> {
  return { vault, accounts: descriptorsOf(secret), hasSeed: Boolean(secret.mnemonic), ...(activeAddress ? { activeAddress } : {}) };
}

// Re-encrypt the mutated secret under the same session key (fresh IV) and refresh the
// in-memory signing keys. Returns the new vault for the service worker to persist.
async function reseal(secret: VaultSecret): Promise<EncryptedVault> {
  const current = requireSession();
  const vault = await encryptSecret(secret, current.key, current.salt);
  session = { ...current, secret, keys: resolveAccounts(secret).keys };
  return vault;
}

function signingKey(address: unknown): Hex {
  const key = requireSession().keys.get(String(address).toLowerCase());
  if (!key) throw new Error('That account is not unlocked');
  return key;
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
      case 'KEYRING_STATUS':
        return { unlocked: Boolean(session), addresses: session ? [...session.keys.keys()] : [] };
      case 'KEYRING_LOCK':
        session = null;
        return { locked: true };

      // Stateless: return words and forget them. The popup carries the phrase through
      // backup + confirm; only the final {mnemonic, passphrase} comes back here to seal.
      case 'GENERATE_MNEMONIC':
        return { mnemonic: generateSeedPhrase(message.wordCount === 24 ? 24 : 12) };

      // The ONLY way a new vault is sealed: from a validated BIP-39 phrase, whether freshly
      // generated (create) or supplied by the user (restore). There is deliberately no
      // create-from-private-key sibling any more - a vault born without a seed could never
      // derive accounts and had no phrase to reveal, a permanent dead end. Private keys are
      // imported into an existing wallet via ACCOUNT_IMPORT_KEY instead.
      case 'VAULT_CREATE': {
        const mnemonic = assertValidMnemonic(String(message.mnemonic));
        const secret: VaultSecret = { mnemonic, hdIndices: [0], importedKeys: [] };
        const sealed = await sealVault(secret, String(message.passphrase));
        open(secret, sealed.key, sealed.salt);
        return keyringResult(secret, sealed.vault, mnemonicAddress(mnemonic, 0));
      }
      // The upgrade route for a legacy key-only vault: keep the imported keys, adopt the
      // phrase as the wallet's seed, and derive the first HD account. Refused (inside
      // addSeedToSecret) when a phrase already exists.
      case 'VAULT_ADD_SEED': {
        const current = requireSession();
        const secret = addSeedToSecret(current.secret, String(message.mnemonic));
        const vault = await reseal(secret);
        return keyringResult(secret, vault, mnemonicAddress(secret.mnemonic!, 0));
      }
      case 'VAULT_UNLOCK': {
        const opened = await openVault(message.vault as StoredVault, String(message.passphrase));
        open(opened.secret, opened.key, opened.salt);
        return { ...keyringResult(opened.secret, opened.vault), migrated: opened.migrated };
      }

      case 'ACCOUNT_ADD': {
        const current = requireSession();
        if (!current.secret.mnemonic) throw new Error('This wallet has no Secret Recovery Phrase yet. Add one first; then new accounts can be derived from it.');
        const nextIndex = nextHdIndex(current.secret.hdIndices);
        const secret: VaultSecret = { ...current.secret, hdIndices: [...current.secret.hdIndices, nextIndex] };
        const vault = await reseal(secret);
        return keyringResult(secret, vault, mnemonicAddress(secret.mnemonic!, nextIndex));
      }
      case 'ACCOUNT_IMPORT_KEY': {
        const current = requireSession();
        const privateKey = normalizePrivateKey(String(message.privateKey));
        if (current.keys.has(keyAddress(privateKey).toLowerCase())) throw new Error('That account is already in your wallet');
        const secret: VaultSecret = { ...current.secret, importedKeys: [...current.secret.importedKeys, privateKey] };
        const vault = await reseal(secret);
        return keyringResult(secret, vault, keyAddress(privateKey));
      }
      case 'ACCOUNT_REMOVE': {
        const current = requireSession();
        const target = String(message.address).toLowerCase();
        const descriptors = descriptorsOf(current.secret);
        if (descriptors.length <= 1) throw new Error('Keep at least one account');
        const found = descriptors.find((descriptor) => descriptor.address.toLowerCase() === target);
        if (!found) throw new Error('Unknown account');
        const secret: VaultSecret = found.type === 'hd'
          ? { ...current.secret, hdIndices: current.secret.hdIndices.filter((index) => mnemonicAddress(current.secret.mnemonic!, index).toLowerCase() !== target) }
          : { ...current.secret, importedKeys: current.secret.importedKeys.filter((key) => keyAddress(key).toLowerCase() !== target) };
        const vault = await reseal(secret);
        return keyringResult(secret, vault);
      }

      // Reveal re-authenticates against the passed vault; it does not rely on session state.
      case 'REVEAL_SEED': {
        const opened = await openVault(message.vault as StoredVault, String(message.passphrase));
        if (!opened.secret.mnemonic) throw new Error('This wallet has no Secret Recovery Phrase');
        return { mnemonic: opened.secret.mnemonic };
      }
      case 'REVEAL_PRIVATE_KEY': {
        const opened = await openVault(message.vault as StoredVault, String(message.passphrase));
        const privateKey = resolveAccounts(opened.secret).keys.get(String(message.address).toLowerCase());
        if (!privateKey) throw new Error('Unknown account');
        return { privateKey };
      }

      case 'SIGN_TRANSACTION':
        return { raw: await signTransaction(signingKey(message.address), reviveTransaction(message.transaction)) };
      case 'SIGN_MESSAGE':
        return { signature: await signPersonalMessage(signingKey(message.address), message.data as Hex) };
      case 'SIGN_TYPED_DATA':
        return { signature: await signTypedData(signingKey(message.address), message.typedData) };

      default:
        throw new Error(`Unknown keyring request: ${message.type}`);
    }
  })().then((result) => sendResponse({ result })).catch((error: unknown) => {
    sendResponse({ error: error instanceof Error ? error.message : String(error) });
  });
  return true;
});
