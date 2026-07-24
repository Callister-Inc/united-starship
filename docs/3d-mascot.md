# The 3D mascot: a voxel brain-hammer

UnSafe Wallet's onboarding/lock hero shows an animated 3D mascot: a **pixel/voxel hammer whose striking head is a steel brain** (AI brain + developer's hammer) on a wooden handle with a hazard-amber grip.
It is built with [three.js](https://threejs.org), bundled locally, and lazy-loaded so it never touches the popup or service-worker critical path.

This document is the how-to: how it is structured, how it is loaded, how to change the model or build a different one, and the trade-offs.

## Where it lives

| File | Role |
|---|---|
| `src/mascot.ts` | The whole scene: renderer, camera, lights, the voxel model, and the animation loop. Bundled to `dist/mascot.js`. |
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
  model     = buildVoxels() -> InstancedMeshes                  // the mascot itself
  loop      = requestAnimationFrame(tick)                       // orient + animate + render
```

### The model: voxels, not a mesh file

`buildVoxels()` returns three lists of unit cubes (`steel`, `wood`, `hazard`), each a `{x, y, z, color}`. They are drawn with **`THREE.InstancedMesh`** (one geometry, one draw call per material, per-instance colour via `setColorAt`). Three materials give the three surfaces their look:

- **steel** - `MeshStandardMaterial` with high `metalness`, low `roughness` (chrome brain, needs the environment map to reflect).
- **wood** - `MeshStandardMaterial` with near-zero `metalness`, high `roughness` (matte handle).
- **hazard** - amber `MeshStandardMaterial` with `emissive` (the glowing grip band).

The brain is not a smooth ellipsoid: its surface radius is modulated by a `wrinkle()` field (mirrored across x for two hemispheres), tapered toward the top for a pointy crown, with sulcus/fissure cubes recessed inward along the surface normal to carve visible gyri. Change those parameters (`rx/ry/rz`, `taper`, `wrinkle`) to reshape the head.

A fourth `InstancedMesh` reuses the same instances with a wireframe `MeshBasicMaterial` (additive blending); its opacity is pulsed in the loop to give the "holographic" shimmer.

### The animation loop

Each frame `tick()`:

1. Reads whether the pointer is active (moved within ~1.1s).
2. **Cursor-follow (active):** the target yaw/pitch come from the normalized pointer position over the hero, clamped to a natural range, and the model's rotation is damped toward it.
3. **Idle (pointer away):** the model slowly spins, gently bobs, and the wireframe overlay pulses stronger, so it "rotates and changes" on its own.
4. Renders, and on the first frame adds `.webgl-ready` to `#hero`, which fades the static-logo fallback out via CSS.

## Lazy-loading and the WebGL fallback

The mascot must never bloat the popup, the approval window, or the service worker. It is a **separate esbuild entry** (`dist/mascot.js`, ~520 KB / ~130 KB gzip - almost all of it three.js), loaded only when needed.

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

**MV3 / CSP notes:** three.js is bundled locally (no CDN, no `eval`, no WASM), which satisfies `content_security_policy.extension_pages: "script-src 'self'"`. The renderer uses `alpha:true` so the canvas is transparent and the hero has no border or background - only the hammer shows.

## Swapping the model or building another design

You have two routes.

### A. Keep it hand-built (voxels), change the geometry

Edit `buildVoxels()` in `src/mascot.ts`. It is pure data - push `{x, y, z, color}` cubes into the `steel` / `wood` / `hazard` arrays. To build a different creature or object, replace the brain/handle loops with your own. Helpful knobs already there:

- `wrinkle(x,y,z)` - the surface-detail field. More/higher-frequency sine terms = finer texture.
- `taper` - narrows the body toward the top (pointy vs round).
- the per-cube `color` + which array you push to - picks the material.
- `model.scale.setScalar(...)` at the end - overall size in frame.

Rebuild with `npm run build` and reload the extension.

### B. Import a real 3D model (glTF / GLB)

For an authored model from Blender/MagicaVoxel, use three's `GLTFLoader` instead of `buildVoxels()`:

```ts
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const gltf = await new GLTFLoader().loadAsync(chrome.runtime.getURL('models/mascot.glb'));
const model = gltf.scene;
scene.add(model);
```

Then:

1. Put the `.glb` under `public/models/` and copy it to `dist/` in `scripts/build.mjs` (add it to the `cp(...)` list).
2. Because a dapp does not load it, it does **not** need `web_accessible_resources`; `chrome.runtime.getURL` from the extension's own page is enough.
3. Keep the cursor-follow loop as-is - it rotates `model`, whatever `model` is.
4. Prefer Draco/meshopt-compressed GLB to keep the download small (add the matching decoder if you do).

MagicaVoxel exports voxel art directly to `.obj`/`.gltf` if you want to stay in the voxel aesthetic without hand-coding cubes.

## Bundle-size trade-offs (be honest)

- `dist/mascot.js` is ~**520 KB** (~130 KB gzip); essentially all of it is three.js core + `RoomEnvironment` + `PMREMGenerator`.
- It is downloaded/parsed **only** on the onboarding/lock hero, **only** when WebGL is available and reduced-motion is off.
- The always-loaded critical path is untouched: `popup.js` ~8 KB, `background.js` ~45 KB, `onboarding.js` ~4 KB (the loader, not three.js).
- If you want to shrink it: import only the three.js classes you use (already the case), drop `RoomEnvironment`/`PMREMGenerator` and light the metal with a small hand-made env map, or ship the mascot only in the onboarding tab (it already is) and never in the popup (it already is not).

If the mascot is ever considered too heavy for a release, the fallback is free: delete the `mountMascot()` call (or ship without `mascot.js`) and the static logo hero remains, pixel-perfect and identical to the app icon.
