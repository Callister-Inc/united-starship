# UnSafe Wallet - brand & logo rationale

## Concept: the brain-hammer

UnSafe Wallet's mark is a **voxel brain-hammer**: a chrome/steel brain forms the striking head of a developer's hammer.
The two halves say exactly what the product is.

- **The brain (AI / steel):** UnSafe Wallet is the developer wallet for the blAIcos world of AI-assisted, fork-based development.
- **The hammer (build tool):** it is a workshop instrument, not a consumer app. You reach for it to build and break things on a throwaway chain.
- **The hazard-amber grip:** the "unsafe" trade-off is designed in, not bolted on. The same caution colour carries the permanent "test keys only" warning throughout the UI.

The pixel/voxel construction is deliberate and shared with the animated 3D mascot ([docs/3d-mascot.md](../docs/3d-mascot.md)): the logo is the mascot's silhouette, so the static icon and the moving hero read as one identity.

## Why it is not MetaMask

The brief requires an identity that could never be mistaken for MetaMask, and never impersonates it.

- **No fox, no animal.** The hero is a tool + an organ, not a creature.
- **No MetaMask orange.** MetaMask's brand is a warm amber (~`#F6851B`). UnSafe's accent is a distinctly more yellow **hazard amber `#FFC400`**, used as caution signage, and the dominant colour is cool **chrome steel**, which MetaMask never uses.
- **Different gestalt.** Cool graphite + steel + a single hazard stripe reads as "industrial / dev-tool / danger", the opposite of MetaMask's soft consumer look.

## Palette

| Token | Hex | Use |
|---|---|---|
| Void | `#0D1119` | Deepest background |
| Panel | `#1B2230` | Raised surfaces, tile top |
| Steel highlight | `#EAF2FB` | Chrome brain highlight, primary text |
| Steel | `#9FB0C4` | Steel mid, secondary text |
| Steel shadow | `#5A6B80` | Steel shading, muted text |
| Groove | `#2A3342` | Brain grooves, outlines, borders |
| **Hazard amber** | **`#FFC400`** | The one accent: warnings, primary CTAs, focus |
| Hazard deep | `#D89A00` | Accent shadow / pressed |
| Danger red | `#FF4D4D` | Destructive-only (errors, remove) |

Boldness is spent in exactly one place: the hazard amber. Everything else stays quiet steel-on-graphite.

## Typography

The extension bundles no web fonts (MV3 CSP + zero external requests), so the type system is a strong system stack:
Inter / system-ui for UI, a heavy weight with tight tracking for display, and `ui-monospace` for addresses, hashes, and RPC URLs (the data the wallet exists to show verbatim).

## Assets

Everything is generated from one source of truth, `scripts/make-logo.mjs` (`npm run brand`):

- `public/icon.svg` - master mark (rounded app tile).
- `public/icons/icon-{16,32,48,128}.png` - the manifest icon set, rasterised from the master.
- `public/brand/mark.svg` - the mark for reuse in UI/hero.
- `public/brand/promo-440x280.svg` + `store/assets/promo-tile-440x280.png` - Chrome Web Store small promo tile.
- `public/brand/marquee-1400x560.svg` + `store/assets/marquee-1400x560.png` - marquee promo tile.
- `store/assets/store-icon-128.png` - the 128x128 store listing icon.

PNGs are rasterised with `rsvg-convert` (or ImageMagick); the SVG sources are the canonical originals and are committed alongside the PNGs.
