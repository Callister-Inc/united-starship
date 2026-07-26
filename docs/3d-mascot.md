# The 3D mascot: the courier

United Starship's onboarding, popup, and lock heroes show an animated 3D mascot: **the courier**, a low-poly exploration dropship - a broad, very flat delta hull in faceted white/light-grey panels, with upswept wingtips, twin outward-canted tail fins, amber cockpit glass and twin amber exhausts.
It is original geometry for this project and is not modelled on any franchise ship (rationale and the IP note: [`store/BRAND.md`](../store/BRAND.md)); the static emblem in `scripts/make-logo.mjs` is the same ship drawn top-down in pixels.
It is built with [three.js](https://threejs.org), bundled locally, and lazy-loaded so it never touches the popup or service-worker critical path.

This document is the how-to: how it is structured, how it is loaded, how to change the model or build a different one, and the trade-offs.

## Where it lives

| File | Role |
|---|---|
| `src/mascot.ts` | The whole scene: renderer, camera, lights, the ship, and the animation loop. Bundled to `dist/mascot.js`. |
| `src/onboarding.ts` | The hero page. Detects WebGL and injects `mascot.js` on demand (see [Lazy-loading](#lazy-loading-and-the-webgl-fallback)). |
| `public/onboarding.html` | Hosts `<canvas id="mascot-canvas">` inside `<div id="hero">`, over a static-logo `.hero-fallback`. |
| `scripts/build.mjs` | Declares `mascot` as its own esbuild entry point so three.js stays out of every other bundle. |

## How it is structured

`src/mascot.ts` is a single self-invoking module. The shape is the standard three.js quartet plus a build step:

```
initMascot()
  renderer  = new THREE.WebGLRenderer({ canvas, alpha:true })   // transparent -> floats on the page
  scene     = new THREE.Scene()
  camera    = new THREE.PerspectiveCamera(...)
  scene.environment = PMREMGenerator.fromScene(new RoomEnvironment())  // studio reflections for chrome
  lights    = HemisphereLight + two DirectionalLights
  model     = buildShip() -> extruded plate meshes               // the ship itself
  streaks   = buildStreaks() -> one LineSegments                 // stars flying past
  loop      = requestAnimationFrame(tick)                       // orient + animate + render
```

### The model: extruded plates, not a mesh file

`buildShip()` assembles the ship from **2D outlines extruded into chamfered plates**. One helper does all of it:

```ts
plate(points, thickness, axis, bevel)   // Shape -> ExtrudeGeometry, bevelSegments: 1
```

`axis: 'deck'` lays the outline flat (beam/length, thickness vertical) for the hull, wingtips, spine, canopy and the inset deck panels; `axis: 'fin'` stands it upright (length/height, thickness across the beam) for the tail fins. `bevelSegments: 1` is what gives every edge a single hard chamfer instead of a smooth round - that plus `flatShading: true` on the materials is the whole faceted low-poly look. The outlines are module constants (`HULL`, `WINGTIP`, `SPINE`, `FIN`), so reshaping the ship means editing a list of points.

Four materials:

- **hull / hullHi / hullLo** - `MeshStandardMaterial`, moderate `metalness`, `flatShading`. Three tones so panels read against each other.
- **panel** - dark, matte: the belly plate, nozzle housings, and the inset deck panels and chines.
- **hazard** - amber with `emissive`: cockpit glass, wingtip nav lights, exhaust plumes.

Two structural details worth knowing before you edit:

- The wingtips are children of a **hinge group** placed at the wing joint, so `rotation.z` folds them up about that joint rather than about the ship's centreline.
- Every mesh's geometry is baked into world space once (`applyMatrix4(matrixWorld)`) into a `parts` list; those baked copies are re-drawn with a wireframe `MeshBasicMaterial` (additive blending) as one "hologram" shell whose opacity is pulsed in the loop. Bake **before** `model.position.z` is set, or the shell doubles the offset.
- `model.position.z` recentres the hull on its own bounding box, so the ship yaws about its middle instead of orbiting its nose.

### The animation loop

Each frame `tick()`:

1. Reads whether the pointer is active (moved within ~1.1s).
2. **Cursor-follow (active), a full 360 degrees:** the pointer's offset from the hero centre is converted into a *bearing on the ship's own ground plane* - `atan2(sx * sinTilt, sy)`, where `sinTilt` comes from the camera's height - so the nose points at the pointer wherever it is, including behind and around the ship. The yaw is **unclamped**; it is damped along the shortest arc (`atan2(sin d, cos d)`) so wrapping past +/-pi never snaps. The ship also banks into its own turn (roll proportional to the yaw step it just took) and pitches slightly with the pointer's reach.
3. **Idle (pointer away):** the ship sweeps slowly round the compass, bobs, rolls lazily, and the wireframe overlay pulses stronger, so it "flies and changes" on its own.

The three rotations live in **nested groups** - `pitch -> yaw -> bank` - because bank has to happen in the ship's own frame; a single Euler would roll it about the world axis and look wrong.

### Star streaks

`buildStreaks(count, spread, far)` returns one `THREE.LineSegments` plus a `step(dt)`: the whole field is a single geometry and a single draw call (14 segments in the popup, 24 on the onboarding hero), with no particle system anywhere near it. Each streak is one segment lying along the flight axis, travelling from `+far` to `-far`; its length is tied to its speed, so a fast star blurs longer. After it passes it **waits a random beat** before coming round again, which is what keeps the field occasional rather than a constant starfield competing with the wallet UI.

The field is a child of `bankGroup`, i.e. of the ship's own frame, so the stars always run along the heading the ship is currently pointing: turn the ship and the whole flight direction turns with it.

Two rules that are easy to break here, both because the canvas is transparent and the material blends additively:

- A streak that is waiting must **collapse to a zero-length segment**, not merely be coloured black. A dim additive line still writes alpha, which hides the hero's own CSS background behind it - it renders as a dark scratch across the hero.
- For the same reason every drawn streak keeps a **brightness floor** and both endpoints share one value. Fading a tail to near-zero brings the dark-scratch artefact back.

Under `prefers-reduced-motion: reduce` the field is not built at all.
4. Renders, and on the first frame adds `.webgl-ready` to `#hero`, which fades the static-logo fallback out via CSS.

## Lazy-loading and the WebGL fallback

The mascot must never bloat the popup, the approval window, or the service worker. It is a **separate esbuild entry** (`dist/mascot.js`, ~558 KB / ~143 KB gzip - almost all of it three.js), loaded only when needed.

`src/onboarding.ts` decides:

```ts
function mountMascot() {
  const canvas = document.querySelector('#mascot-canvas');
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  if (!gl || matchMedia('(prefers-reduced-motion: reduce)').matches) return; // keep the static logo
  const s = document.createElement('script');
  s.src = 'mascot.js';           // 'self' -> allowed by the MV3 CSP (script-src 'self')
  s.onerror = () => s.remove();
  document.body.appendChild(s);
}
```

So the wallet is fully usable with no WebGL, no three.js download, and no motion when the user opts out. The static `icons/icon-128.png` in `.hero-fallback` is always present; the 3D scene simply upgrades it.

**MV3 / CSP notes:** three.js is bundled locally (no CDN, no `eval`, no WASM), which satisfies `content_security_policy.extension_pages: "script-src 'self'"`. The renderer uses `alpha:true` so the canvas is transparent and the hero has no border or background - only the ship shows.

## Swapping the model or building another design

You have two routes.

### A. Keep it hand-built (extruded plates), change the geometry

Edit the outlines at the top of `src/mascot.ts`. They are pure data - lists of `[beam, length]` (or `[length, height]` for the fins) points. Helpful knobs already there:

- `HULL` / `WINGTIP` / `SPINE` / `FIN` - the outlines themselves. Keep them convex-ish and low-vertex; the faceted look depends on it.
- `LEN_NOSE` / `LEN_TAIL` / `SPAN` / `TIP` / `DECK` - overall proportions. Flat and broad is the design; raising `DECK` much makes it read bulky.
- `bevel` per plate - bigger chamfer = softer facets.
- `pitchGroup.scale.setScalar(...)` and the `camY` / `camZ` pair - size in frame and how far down the camera looks. Check **both** heroes after changing either: the popup hero is short and wide, the onboarding hero is tall.

**If you change the ship, change the emblem with it.** `scripts/make-logo.mjs` holds the same outlines and rasterises them top-down; they are meant to stay one ship. Run `npm run brand`, re-rasterise the PNGs, and look at the 16px icon.

Rebuild with `npm run build` and reload the extension.

### B. Import a real 3D model (glTF / GLB)

For an authored model from Blender or any other DCC tool, use three's `GLTFLoader` instead of `buildShip()`:

```ts
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const gltf = await new GLTFLoader().loadAsync(chrome.runtime.getURL('models/mascot.glb'));
const model = gltf.scene;
scene.add(model);
```

Then:

1. Put the `.glb` under `public/models/` and copy it to `dist/` in `scripts/build.mjs` (add it to the `cp(...)` list).
2. Because a dapp does not load it, it does **not** need `web_accessible_resources`; `chrome.runtime.getURL` from the extension's own page is enough.
3. Keep the cursor-follow loop as-is - it rotates the `pitch`/`yaw`/`bank` groups, whatever they contain. Put your model inside `bankGroup` nose-first along +Z, or the bearing maths will point the wrong end at the pointer.
4. Prefer Draco/meshopt-compressed GLB to keep the download small (add the matching decoder if you do).


## Bundle-size trade-offs (be honest)

- `dist/mascot.js` is ~**558 KB** (~143 KB gzip); essentially all of it is three.js core + `RoomEnvironment` + `PMREMGenerator` + `ExtrudeGeometry`.
- It is downloaded/parsed **only** on the onboarding/lock hero, **only** when WebGL is available and reduced-motion is off.
- The always-loaded critical path is untouched: `popup.js` ~8 KB, `background.js` ~45 KB, `onboarding.js` ~4 KB (the loader, not three.js).
- If you want to shrink it: import only the three.js classes you use (already the case), drop `RoomEnvironment`/`PMREMGenerator` and light the metal with a small hand-made env map, or ship the mascot only in the onboarding tab (it already is) and never in the popup (it already is not).

If the mascot is ever considered too heavy for a release, the fallback is free: delete the `mountMascot()` call (or ship without `mascot.js`) and the static logo hero remains, pixel-perfect and identical to the app icon.
