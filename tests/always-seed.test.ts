import { describe, expect, it } from 'vitest';
import offscreenSrc from '../src/offscreen.ts?raw';
import backgroundSrc from '../src/background.ts?raw';

// Regression guard for the shipped dead end: a wallet created by importing a bare private
// key had no seed, so Add account and Reveal Secret Recovery Phrase were gone forever and
// the only exit was a reset that destroyed the key. The rule now is that EVERY vault
// starts from a BIP-39 phrase (created or restored); private-key import is strictly a
// post-creation action. CI cannot drive an MV3 extension in a browser, so these are
// static checks on the two files that enforce the rule, alongside the unit tests of
// addSeedToSecret / nextHdIndex in keyring.test.ts.
describe('every vault starts from a seed', () => {
  it('the offscreen keyring has no create-from-private-key path', () => {
    expect(offscreenSrc).not.toMatch(/VAULT_CREATE_FROM_KEY/);
    // and no other handler seals a seedless secret
    expect(offscreenSrc).not.toMatch(/mnemonic:\s*null/);
  });

  it('the service worker refuses key import until a wallet exists', () => {
    expect(backgroundSrc).not.toMatch(/VAULT_CREATE_FROM_KEY/);
    expect(backgroundSrc).toMatch(/case 'WALLET_IMPORT_KEY': \{\s*const status = await keyringStatus\(\);\s*if \(!status\.exists\) throw/);
  });

  it('a legacy key-only wallet has the add-a-phrase route out', () => {
    expect(offscreenSrc).toMatch(/case 'VAULT_ADD_SEED'/);
    expect(backgroundSrc).toMatch(/case 'WALLET_ADD_SEED'/);
  });

  it('hasSeed mirrors the vault secret, not account types', () => {
    // Deriving hasSeed from "some account is hd" was the same dead end in another coat: a
    // seeded wallet whose HD accounts were all removed lost the Add-account and
    // Reveal-phrase UI even though its mnemonic was still in the vault.
    expect(offscreenSrc).toMatch(/hasSeed: Boolean\(secret\.mnemonic\)/);
    expect(backgroundSrc).toMatch(/\[STORAGE_KEYS\.hasSeed\]: result\.hasSeed/);
  });
});
