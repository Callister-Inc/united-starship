import { describe, expect, it } from 'vitest';
import offscreenSrc from '../src/offscreen.ts?raw';
import backgroundSrc from '../src/background.ts?raw';

// Regression guard for the real-browser bug found in store-readiness verification:
// offscreen documents expose only a restricted chrome API surface (chrome.runtime,
// not the storage API), so any chrome.storage access inside the offscreen document
// throws "Cannot read properties of undefined (reading 'local')" at runtime and
// breaks key import / unlock / status. CI cannot load an MV3 extension in a browser,
// so this static check keeps the storage ownership on the service-worker side. The
// vault (seed + imported keys) must flow between worker and offscreen only by message.
describe('offscreen keyring isolation', () => {
  it('offscreen document never touches chrome.storage', () => {
    expect(offscreenSrc).not.toMatch(/chrome\.storage/);
  });

  it('service worker owns the encrypted vault in chrome.storage.local', () => {
    // the vault is read for unlock/reveal and written when accounts change, all from the SW
    expect(backgroundSrc).toMatch(/chrome\.storage\.local\.get\(STORAGE_KEYS\.vault\)/);
    expect(backgroundSrc).toMatch(/\[STORAGE_KEYS\.vault\]: result\.vault/);
  });

  it('keyring messages carry the vault between worker and offscreen', () => {
    // unlock/reveal in the offscreen document receive the vault by message, not from storage
    expect(offscreenSrc).toMatch(/openVault\(message\.vault/);
    // account changes are re-sealed in offscreen memory and returned for the worker to persist
    expect(offscreenSrc).toMatch(/encryptSecret\(secret, current\.key, current\.salt\)/);
  });
});
