# Project agent memory

Project-intrinsic notes that should travel with the code.

## Sharp edges

- **Offscreen documents have NO `chrome.storage` access** (only `chrome.runtime`). The keyring lives in `src/offscreen.ts`; it must never call `chrome.storage`. The service worker (`src/background.ts`) owns the AES-GCM encrypted vault in `chrome.storage.local` and passes it to the offscreen document *by message* on unlock; the decrypted key stays only in offscreen memory. Reintroducing `chrome.storage` into the offscreen document breaks key import/unlock at runtime with `Cannot read properties of undefined (reading 'local')`. Guarded by `tests/offscreen-isolation.test.ts` (static source check, since CI can't drive a browser).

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

## Invariants (do not weaken)

- Test-keys-only posture: the permanent "test keys only - never fund" warning banner shows on every popup/approval/onboarding screen. Never hide or soften it.
- EIP-6963 identity stays honest: `rdns: io.blaicos.unsafe`, `isMetaMask: false`, `isUnsafeWallet: true`. It only claims `window.ethereum` when absent (coexists with MetaMask).
- No analytics/telemetry. The only runtime egress is JSON-RPC to the user's configured RPC URL(s).
