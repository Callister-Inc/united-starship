# Project agent memory

Project-intrinsic notes that should travel with the code.

## Sharp edges

- **Offscreen documents have NO `chrome.storage` access** (only `chrome.runtime`). The keyring lives in `src/offscreen.ts`; it must never call `chrome.storage`. The service worker (`src/background.ts`) owns the AES-GCM encrypted vault in `chrome.storage.local` and passes it to the offscreen document *by message* on unlock; the decrypted seed/keys stay only in offscreen memory. Reintroducing `chrome.storage` into the offscreen document breaks key import/unlock at runtime with `Cannot read properties of undefined (reading 'local')`. Guarded by `tests/offscreen-isolation.test.ts` (static source check, since CI can't drive a browser).

- **HD vault model (v2).** The vault is an AES-256-GCM/PBKDF2 envelope around a JSON `VaultSecret` = `{ mnemonic, hdIndices, importedKeys }` (see `src/keyring.ts`). Public account metadata (`accounts`: id/type/index/address/name, `activeAccountId`) lives in **plaintext** `chrome.storage.local` alongside networks/tokens - addresses are public, so the account switcher can render while locked. The offscreen keyring keeps the derived non-extractable AES key in its unlocked session and **re-seals** (fresh IV, same salt) whenever accounts change, returning the new vault for the SW to persist. A legacy **v1 single-key vault migrates to v2** on unlock (`openVault`), so a PR #2-era install does not crash. All account changes flow SW<->offscreen by message only.

- **viem does NOT validate the BIP-39 checksum.** `mnemonicToAccount` will silently derive a *wrong* wallet from a typo'd phrase. Every imported seed must go through `assertValidMnemonic`/`isValidMnemonic` (backed by `@scure/bip39`'s `validateMnemonic`, a **direct** dep) before it is sealed. Covered by `tests/keyring.test.ts`.

- **The popup mascot hero lives in `public/popup.html` OUTSIDE `#app`.** `src/popup.ts` re-renders `#app` via `innerHTML` on every state change; if the mascot canvas were inside `#app`, three.js would remount every render. Keep `#hero`/`#mascot-canvas` in the static HTML and call `mountMascot()` once. `src/mascot.ts` reads `hero.dataset.mascot === 'compact'` to cap DPR/framerate for the small popup; the onboarding hero (no attribute) runs full quality. The mascot tracks the pointer across the whole surface (window-level `pointermove`), not just over the canvas.

- **CI cannot load an MV3 extension in a browser**, so real-Chrome checks are manual/agent-driven. Two gotchas when sideloading for automation:
  - Stable "Google Chrome" (136+) gates the `--load-extension` switch; you also need `--disable-features=DisableLoadExtensionCommandLineSwitch`, and even then puppeteer's default `--disable-extensions` can block it. **Chrome for Testing** (`~/.cache/puppeteer/chrome/...`) loads unpacked extensions reliably via `--load-extension` + `--disable-extensions-except`.
  - The unpacked extension **ID is deterministic** from the absolute `dist/` path (SHA-256 of the path -> first 16 bytes -> a-p alphabet), so extension pages can be opened directly at `chrome-extension://<id>/popup.html`.
  - For humans, the `chrome://extensions -> Load unpacked` UI path is unaffected by the switch gating.

## Build / architecture

- esbuild multi-entry (`scripts/build.mjs`), IIFE bundles, one per surface: `background`, `content`, `inpage`, `offscreen`, `popup`, `approval`, `onboarding`, `mascot`.
- **`mascot` is a deliberately separate entry**: it bundles three.js (~520 KB) and must stay out of the popup/service-worker critical path. `src/onboarding.ts` lazy-injects `mascot.js` only when WebGL is available and reduced-motion is off; the static logo is the fallback. See `docs/3d-mascot.md`.
- MV3 CSP is `script-src 'self'` - no CDNs, no `eval`, bundle everything locally.

## Brand / assets

- All marks are generated from one source: `scripts/make-logo.mjs` (`npm run brand`) emits `public/icon.svg` + `public/brand/*.svg`. PNGs are rasterized with `rsvg-convert` (or ImageMagick) and committed. Store submission kit lives in `store/` and `docs/` (see `store/BRAND.md`, `store/LISTING.md`, `store/PRIVACY.md`, `docs/privacy.html`).

- **Catalog logos are generated, not hand-edited.** `public/logos/{networks,tokens}/*.svg` are emitted by `scripts/make-catalog-logos.mjs`; editing an SVG directly is silently undone the next time anyone runs the script. To add a catalog entry, add a glyph function + a `NETWORKS`/`TOKENS` key there, run `node scripts/make-catalog-logos.mjs`, and commit the SVG alongside the `src/catalog.ts` entry. The generator is deterministic, so a rerun that touches existing files means a real change - `git status` showing only the new files is the regression check. Each mark is **original geometry** drawn to resemble the project's standard mark (published logos are visual reference only, never copied in); see `ASSETS.md`. Two sizing constraints: the popup renders these at 22px (networks) and 30px (tokens) inside a `border-radius: 50%` clip, so the brand-colour disc must fill the 32x32 canvas and the glyph must survive at ~20px. Verify by rasterizing (`rsvg-convert -w 22`) and looking, not by reasoning.

## Invariants (do not weaken)

- Test-keys-only posture: the permanent "test keys only - never fund" warning banner shows on every popup/approval/onboarding screen. Never hide or soften it.
- EIP-6963 identity stays honest: `rdns: io.blaicos.unsafe`, `isMetaMask: false`, `isUnsafeWallet: true`. It only claims `window.ethereum` when absent (coexists with MetaMask).
- No analytics/telemetry. The only runtime egress is JSON-RPC to the user's configured RPC URL(s).
