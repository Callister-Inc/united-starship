# United Starship - brand & logo rationale

**Product name:** United Starship (short form **USS**). **Publisher:** Callister Inc.
The product shipped previously as “UnSafe Wallet”. That name did safety work by itself; this one does not, which is why the hazard signage in both the identity and the UI has to carry the whole warning now (see [Hazard signage](#hazard-signage)).

## Concept: the courier

The mark is an **original exploration starship** - internally, "the courier": a broad, very flat delta hull with a chamfered prow, wings whose tips angle up, twin outward-canted tail fins, an amber cockpit, and twin amber exhausts sunk into the trailing edge.

- **A ship, because the job is exploration.** You fly this wallet into chains you run yourself - a local node, a fork of mainnet, somebody's staging chain - look around, break things, and come back. The name is a ship registry prefix and the mark is the ship it names.
- **Flat, wide, and hard-edged, not sleek-organic.** The hull is faceted white/light-grey panelling with visible panel lines: a working craft, a dropship, not a luxury liner. Same posture as the product - a workshop instrument, not a consumer app.
- **The amber is the dangerous end.** The one accent colour appears where a ship's energy is: the cockpit glass, the wingtip nav lights, and the exhaust plumes. It is the same hazard amber as the permanent "DEV WALLET - TEST KEYS ONLY" banner, so the caution colour is designed into the identity rather than bolted onto the UI.

The static emblem and the animated 3D mascot are **the same ship**, drawn from the same outlines: `scripts/make-logo.mjs` rasterises it top-down onto a 32x32 pixel grid (crisp at 128px, still legible at 16px), and `src/mascot.ts` builds it as faceted low-poly plates ([docs/3d-mascot.md](../docs/3d-mascot.md)). One identity, two media.

### Originality and IP

The ship is drawn from scratch for this project, from a written brief about proportion and stance: flat broad delta, upswept wingtips, twin canted fins, panelled faceting. It is **deliberately not** the silhouette of any existing franchise ship - in particular there is no disc saucer with two outboard nacelles on pylons, no franchise insignia, and no Starfleet-style delta or any other badge. The mark carries no insignia at all. Reference images of the general "sleek exploration ship" idea were used for proportion and stance only; no existing ship, model, or logo was traced, copied, or evoked closely enough to be recognisable as that ship.

## Hazard signage

The name no longer warns anyone, so these carry it instead, and none of them is optional:

- The permanent hazard-amber banner on every popup, approval, and onboarding screen: "DEV WALLET - TEST KEYS ONLY. For local and forked chains: never import a key or fund an account that holds real funds."
- The `⚠ TEST KEYS ONLY` chip in every store lockup (promo tile, marquee). Do not ship a lockup without it.
- The amber accent itself, kept scarce so it still reads as caution.

## Why it is not MetaMask

The brief requires an identity that could never be mistaken for MetaMask, and never impersonates it.

- **No fox, no animal.** The hero is a machine, not a creature.
- **No MetaMask orange.** MetaMask's brand is a warm amber (~`#F6851B`). United Starship's accent is a distinctly more yellow **hazard amber `#FFC400`**, used as caution signage, and the dominant colour is cool **chrome steel**, which MetaMask never uses.
- **Different gestalt.** Cool graphite + steel + a single hazard stripe reads as "industrial / dev-tool / danger", the opposite of MetaMask's soft consumer look.
- **Different shape language.** A faceted flat-delta craft on a dark tile shares nothing with a rounded orange fox head.

## Palette

| Token | Hex | Use |
|---|---|---|
| Void | `#0D1119` | Deepest background |
| Panel | `#1B2230` | Raised surfaces, tile top |
| Steel highlight | `#EAF2FB` | Sunlit hull panels, primary text |
| Steel | `#9FB0C4` | Hull mid-tone, secondary text |
| Steel shadow | `#5A6B80` | Shaded hull panels, muted text |
| Groove | `#2A3342` | Panel lines, outlines, borders |
| **Hazard amber** | **`#FFC400`** | The one accent: warnings, primary CTAs, focus |
| Hazard deep | `#D89A00` | Accent shadow / pressed |
| Danger red | `#FF4D4D` | Destructive-only (errors, remove) |

Boldness is spent in exactly one place: the hazard amber. Everything else stays quiet steel-on-graphite.

## Wordmark

The wordmark is **United Starship**, set in the display stack (heavy weight, tight tracking) with the leading **U** in hazard amber `#FFC400` and the rest in steel highlight `#F4F8FD`.
That single accented letter is the whole wordmark rule: it echoes the ship's one amber accent, and it is the same treatment the old wordmark used on its first syllable.

- Always written **United Starship** - two words, "Starship" as one word, capitalised, no "Wallet" suffix, never "UNITED STARSHIP" in body copy. **USS** is the accepted short form in running text and in identifiers (`window.ussEthereum`).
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
