import { describe, expect, it } from 'vitest';
import offscreenSrc from '../src/offscreen.ts?raw';
import backgroundSrc from '../src/background.ts?raw';

// Regression guard for the real-browser bug found in store-readiness verification:
// offscreen documents expose only a restricted chrome API surface (chrome.runtime,
// not the storage API), so any chrome.storage access inside the offscreen document
// throws "Cannot read properties of undefined (reading 'local')" at runtime and
// breaks key import / unlock / status. CI cannot load an MV3 extension in a browser,
// so this static check keeps the storage ownership on the service-worker side.
describe('offscreen keyring isolation', () => {
  it('offscreen document never touches chrome.storage', () => {
    expect(offscreenSrc).not.toMatch(/chrome\.storage/);
  });

  it('service worker owns the encrypted vault in chrome.storage.local', () => {
    // vault is read for status/unlock and written on import from the service worker
    expect(backgroundSrc).toMatch(/chrome\.storage\.local\.get\(STORAGE_KEYS\.vault\)/);
    expect(backgroundSrc).toMatch(/\[STORAGE_KEYS\.vault\]: vault/);
  });

  it('keyring messages carry the vault between worker and offscreen', () => {
    // unlock in the offscreen document receives the vault by message, not from storage
    expect(offscreenSrc).toMatch(/unlock\(message\.vault/);
    // import returns the encrypted vault so the worker can persist it
    expect(offscreenSrc).toMatch(/return \{ vault, address: vault\.address \}/);
  });
});
