# Mjolnir - brand & logo rationale

**Product name:** Mjolnir. **Publisher:** Callister Inc.
The product was previously named “UnSafe Wallet”; the mark, palette, and mascot are unchanged by the rename - a hammer was always the emblem, and Mjolnir is a hammer.

## Concept: the brain-hammer

Mjolnir's mark is a **voxel brain-hammer**: a chrome/steel brain forms the striking head of a developer's hammer.
The name follows the mark rather than the other way round: the emblem was a hammer first, so **Mjolnir** names what was already being drawn.
The two halves say exactly what the product is.

- **The brain (steel / chrome):** Mjolnir is the developer wallet for the blAIcos world of AI-assisted, fork-based development. The striking head is always cool chrome steel.
- **The hammer (build tool):** it is a workshop instrument, not a consumer app. You reach for it to build and break things on a throwaway chain. The handle is **brown wooden** (`#8A5A2B`, matching the 3D mascot's wood), so the icon reads as a real hammer, not a steel bar.
- **The hazard-amber grip:** the guardrail-free trade-off is designed in, not bolted on. The amber grip band around the wooden handle carries the same caution colour as the permanent "DEV WALLET - TEST KEYS ONLY" warning throughout the UI. This matters more now than it did under the old name: the name no longer warns anyone, so the caution signage in the identity and the UI has to.

The pixel/voxel construction is deliberate and shared with the animated 3D mascot ([docs/3d-mascot.md](../docs/3d-mascot.md)): the logo is the mascot's silhouette, so the static icon and the moving hero read as one identity.

## Why it is not MetaMask

The brief requires an identity that could never be mistaken for MetaMask, and never impersonates it.

- **No fox, no animal.** The hero is a tool + an organ, not a creature.
- **No MetaMask orange.** MetaMask's brand is a warm amber (~`#F6851B`). Mjolnir's accent is a distinctly more yellow **hazard amber `#FFC400`**, used as caution signage, and the dominant colour is cool **chrome steel**, which MetaMask never uses.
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
| **Wood (handle)** | **`#8A5A2B`** | Hammer handle - brown, matches the 3D mascot (`#6A4320` grain shadow) |
| **Hazard amber** | **`#FFC400`** | The one accent: warnings, primary CTAs, focus |
| Hazard deep | `#D89A00` | Accent shadow / pressed |
| Danger red | `#FF4D4D` | Destructive-only (errors, remove) |

Boldness is spent in exactly one place: the hazard amber. Everything else stays quiet steel-on-graphite.

## Wordmark

The wordmark is **Mjolnir**, set in the display stack (heavy weight, tight tracking) with the leading **M** in hazard amber `#FFC400` and the rest in steel highlight `#F4F8FD`.
That single accented letter is the whole wordmark rule: it echoes the emblem's one amber grip band, and it is the same treatment the old wordmark used on its first syllable.

- Always written **Mjolnir** - one word, capital M, no diacritics, no "Wallet" suffix, never "MJOLNIR" in body copy.
- The publisher is written **Callister Inc** (no comma, no period).
- Never lock the wordmark up with another wallet's name or mark, and never imply endorsement by one.
- In store artwork the wordmark always appears with the hazard chip (`⚠ TEST KEYS ONLY`) in the same lockup; the name is calm, so the artwork must not be. Do not ship a lockup without it.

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

## Catalog network / token logos

The common-network and common-token logos shown in the network switcher and token list live under `public/logos/{networks,tokens}/*.svg` and are generated by `scripts/make-catalog-logos.mjs`.
They are original simplified marks drawn to resemble each project's standard chain/token mark, in that project's brand colour, bundled locally because the MV3 CSP forbids remote images.
See [`ASSETS.md`](../ASSETS.md) for the full attribution and trademark note.
