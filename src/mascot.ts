// United Starship 3D mascot: the "courier", a low-poly exploration dropship.
// Lazy-loaded (bundled as its own mascot.js) and mounted onto the onboarding/popup/lock
// hero only when WebGL is available; the static logo is the fallback.
//
// The ship is ORIGINAL geometry designed for this project (see store/BRAND.md): a broad,
// very flat delta hull with a chamfered prow, wings whose tips angle up, twin
// outward-canted tail fins, a raised dorsal spine with amber cockpit glass, and twin amber
// exhausts sunk into the trailing edge. It is built from faceted, panel-lined plates -
// flat-shaded, white/light-grey, deliberately hard-edged. It is NOT modelled on any
// existing franchise ship: there is no disc saucer with outboard nacelles on pylons, and
// it carries no insignia of any kind.
//
// Behaviour:
//  - CURSOR-FOLLOW, FULL 360: the ship's nose always points at the pointer, all the way
//    around the hero - the yaw target is the pointer's bearing on the ship's own ground
//    plane, so it keeps turning instead of clamping at the edges, damped along the
//    shortest arc so the wrap past +/-pi never snaps. It banks into its own turn.
//  - DRIFT (idle): pointer still -> a slow yaw sweep, a bob, a lazy roll, and the glowing
//    wireframe "hologram" overlay pulsing in and out over the solid panels.
//  - STAR STREAKS: sparse motion-blurred stars fly past along the ship's own heading (the
//    field is parented to the ship), so it reads as travelling wherever it turns. Dropped
//    entirely under prefers-reduced-motion.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const COLORS = {
  hullHi: 0xdfe8f2,  // sunlit panel
  hull: 0xaebbc9,    // main hull grey
  hullLo: 0x7c8998,  // shaded panel
  panel: 0x2f3947,   // panel lines, belly plating, nozzle housings
  hazard: 0xffc400,  // exhaust plume, cockpit glass, wingtip nav lights
  holo: 0x8fd4ff,    // holographic wireframe
};

// Ship dimensions (model units). Flat and broad is the whole point: a 24-wide span and a
// 19-long hull against a deck only 1.7 deep.
const LEN_NOSE = 11, LEN_TAIL = -8, SPAN = 8.6, TIP = 12.4, DECK = 1.7;

type Pt = [number, number];

// Build an extruded, chamfered plate from a 2D outline. `axis` says which world plane the
// outline lies in: 'deck' = top-down (outline is beam/length, thickness vertical), 'fin' =
// upright (outline is length/height, thickness across the beam).
function plate(points: Pt[], thickness: number, axis: 'deck' | 'fin', bevel = 0.28): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  points.forEach(([a, b], i) => (i ? shape.lineTo(a, b) : shape.moveTo(a, b)));
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.02, thickness - bevel * 2),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
    curveSegments: 1,
  });
  if (axis === 'deck') {
    geo.rotateX(Math.PI / 2);
    geo.translate(0, thickness / 2 - bevel, 0);
  } else {
    geo.rotateY(-Math.PI / 2);
    geo.translate(thickness / 2 - bevel, 0, 0);
  }
  geo.computeVertexNormals();
  return geo;
}

// --- outlines -------------------------------------------------------------
// Main hull: a broad spade-shaped delta. Blunt chamfered prow, long sweeping leading edges
// out to the wing joints, and a trailing edge notched deeply at the centre so the stern
// reads as two swept tails rather than one flat slab.
const HULL: Pt[] = [
  [0, LEN_NOSE],
  [2.6, LEN_NOSE - 2.0],
  [5.0, 5.2],
  [7.2, 1.6],
  [SPAN, -1.2],
  [SPAN, -6.0],
  [5.0, LEN_TAIL],
  [2.4, -5.2],
  [0, -3.4],
  [-2.4, -5.2],
  [-5.0, LEN_TAIL],
  [-SPAN, -6.0],
  [-SPAN, -1.2],
  [-7.2, 1.6],
  [-5.0, 5.2],
  [-2.6, LEN_NOSE - 2.0],
];

// One wingtip panel, in coordinates LOCAL to its wing joint (x = 0 at the joint) so it can
// be hinged up about that joint instead of about the ship's centreline.
const WINGTIP: Pt[] = [
  [0, -1.2],
  [TIP - SPAN, -3.4],
  [TIP - SPAN - 0.4, -5.8],
  [0, -6.0],
];

// Raised dorsal spine: a long narrow faceted ridge down the centre that reads as the
// fuselage on top of the flat delta, with the cockpit at its forward end.
const SPINE: Pt[] = [
  [0, 9.0],
  [1.35, 5.4],
  [1.65, -1.4],
  [1.05, -6.4],
  [-1.05, -6.4],
  [-1.65, -1.4],
  [-1.35, 5.4],
];

// One tail fin, in the length/height plane (x = length aft, y = height): taller than it is
// long, with a raked leading edge and a flat clipped top.
const FIN: Pt[] = [
  [0, 0],
  [-3.4, 0],
  [-3.7, 5.2],
  [-2.0, 5.2],
];

function flat(color: number, metalness = 0.42, roughness = 0.46): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness, flatShading: true });
}

function buildShip(): { model: THREE.Group; parts: THREE.BufferGeometry[] } {
  const model = new THREE.Group();
  const parts: THREE.BufferGeometry[] = [];
  const hullMat = flat(COLORS.hull);
  const hiMat = flat(COLORS.hullHi);
  const loMat = flat(COLORS.hullLo);
  const panelMat = flat(COLORS.panel, 0.25, 0.72);
  const hazardMat = new THREE.MeshStandardMaterial({
    color: COLORS.hazard, metalness: 0.3, roughness: 0.4,
    emissive: COLORS.hazard, emissiveIntensity: 0.75, flatShading: true,
  });

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, place?: (m: THREE.Mesh) => void): THREE.Mesh => {
    const mesh = new THREE.Mesh(geo, mat);
    if (place) place(mesh);
    parent.add(mesh);
    return mesh;
  };
  const deckTop = DECK / 2;

  // hull, plus a darker belly plate slung under it
  add(plate(HULL, DECK, 'deck', 0.34), hullMat, model);
  add(plate(HULL.map(([x, z]) => [x * 0.8, z * 0.84]) as Pt[], 0.45, 'deck', 0.2), panelMat, model,
    (m) => { m.position.y = -DECK / 2 - 0.12; });

  for (const side of [1, -1]) {
    // wingtip: hinged up about its own wing joint, with a nav light riding on it
    const joint = new THREE.Group();
    joint.position.set(side * SPAN, 0, 0);
    joint.rotation.z = side * -0.5; // dihedral: the tip lifts
    model.add(joint);
    add(plate(WINGTIP.map(([x, z]) => [x * side, z]) as Pt[], DECK * 0.58, 'deck', 0.2), hiMat, joint);
    add(new THREE.BoxGeometry(0.42, 0.34, 0.8), hazardMat, joint,
      (m) => { m.position.set(side * (TIP - SPAN - 0.75), 0.1, -5.2); });

    // tail fin, canted outward, set aft on the hull
    add(plate(FIN, 0.42, 'fin', 0.12), hullMat, model, (m) => {
      m.position.set(side * 5.4, deckTop - 0.35, -1.2);
      m.rotation.z = side * 0.4; // canted well out, so the pair reads from above
    });

    // exhaust: a nozzle recessed into the trailing edge, its plume the amber accent
    add(new THREE.BoxGeometry(2.3, 1.9, 1.4), panelMat, model, (m) => { m.position.set(side * 3.1, 0, -5.9); });
    add(new THREE.BoxGeometry(1.7, 1.25, 0.45), hazardMat, model, (m) => { m.position.set(side * 3.1, 0, -6.75); });

    // dark inset panels on the deck: a hatch over the wing root and a slim shoulder chine
    const hatch: Pt[] = [[2.1, 2.6], [4.3, -0.4], [4.0, -1.9], [2.1, -0.8]];
    const chine: Pt[] = [[1.5, 7.8], [3.0, 4.2], [2.6, 3.6], [1.4, 7.2]];
    for (const outline of [hatch, chine]) {
      add(plate(outline.map(([x, z]) => [x * side, z]) as Pt[], 0.1, 'deck', 0.04),
        panelMat, model, (m) => { m.position.y = deckTop - 0.02; });
    }
  }

  // dorsal spine + amber cockpit glass sunk into its forward end
  add(plate(SPINE, 1.4, 'deck', 0.3), hiMat, model, (m) => { m.position.y = deckTop + 0.3; });
  add(plate([[0, 8.2], [0.95, 6.2], [0.8, 4.8], [-0.8, 4.8], [-0.95, 6.2]], 0.5, 'deck', 0.14), hazardMat, model,
    (m) => { m.position.y = deckTop + 0.92; });

  // bake a world-space copy of every panel for the wireframe "hologram" shell
  model.updateMatrixWorld(true);
  model.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) parts.push(mesh.geometry.clone().applyMatrix4(mesh.matrixWorld));
  });
  // The hull runs from z = -8.4 aft to z = 11.5 forward, so shift it back onto its own
  // centre (after baking, so the wireframe shell rides along): the ship then yaws about
  // its middle instead of orbiting its nose.
  model.position.z = -1.5;
  return { model, parts };
}

// --- star streaks ---------------------------------------------------------
// Thin motion-blurred stars flying past, so the ship reads as travelling. Deliberately
// sparse: each streak waits a random beat after it passes before it comes round again, so
// the field is occasional rather than a constant starfield fighting the wallet UI for
// attention. One `LineSegments` for the whole field - one geometry, one draw call, no
// particle system - and the caller parents it to the ship, so the streaks always run along
// whatever heading the ship is currently pointing.
type Streak = { x: number; y: number; z: number; len: number; speed: number; bright: number; wait: number };

function buildStreaks(count: number, spread: number, far: number): { field: THREE.LineSegments; step: (dt: number) => void } {
  const positions = new Float32Array(count * 6);
  const colors = new Float32Array(count * 6);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const field = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  field.frustumCulled = false;

  const spawn = (s: Streak, first: boolean): void => {
    // ring out from the flight axis, so streaks pass around the hull rather than through it
    const angle = Math.random() * Math.PI * 2;
    const radius = 6 + Math.pow(Math.random(), 0.6) * spread;
    s.x = Math.cos(angle) * radius;
    s.y = Math.sin(angle) * radius * 0.62; // flatter field: it reads better in a wide hero
    s.z = first ? -far + Math.random() * far * 2 : far;
    s.speed = 26 + Math.random() * 54;
    s.len = 2.5 + s.speed * (0.10 + Math.random() * 0.09); // faster star, longer blur
    s.bright = 0.5 + Math.random() * 0.5;
    s.wait = first ? Math.random() * 2.4 : 0.6 + Math.random() * 3.4;
  };
  const streaks: Streak[] = Array.from({ length: count }, () => {
    const s = { x: 0, y: 0, z: 0, len: 0, speed: 0, bright: 0, wait: 0 };
    spawn(s, true);
    return s;
  });

  const near = new THREE.Color(COLORS.holo);
  const step = (dt: number): void => {
    for (let i = 0; i < streaks.length; i++) {
      const s = streaks[i]!;
      const p = i * 6, c = i * 6;
      // A streak that is waiting its turn must COLLAPSE to a zero-length segment, not just
      // go black: this material blends additively onto a transparent canvas, so a dim line
      // still writes alpha, hides the hero's own background behind it, and reads as a dark
      // scratch instead of a faint star. Degenerate segments rasterise nothing at all.
      if (s.wait > 0 || s.z < -far) {
        if (s.wait > 0) s.wait -= dt; else spawn(s, false);
        positions.fill(0, p, p + 6);
        colors.fill(0, c, c + 6);
        continue;
      }
      s.z -= s.speed * dt;
      // Fade in as it arrives and out as it leaves, so nothing pops into existence - but
      // only down to a floor, and with both ends of the segment at the same value, for the
      // same reason: everything drawn stays brighter than the background behind it.
      const lit = s.bright * (0.7 + 0.3 * Math.min(1, (far - Math.abs(s.z)) / 10));
      positions[p] = s.x; positions[p + 1] = s.y; positions[p + 2] = s.z;
      positions[p + 3] = s.x; positions[p + 4] = s.y; positions[p + 5] = s.z + s.len;
      colors[c] = colors[c + 3] = near.r * lit;
      colors[c + 1] = colors[c + 4] = near.g * lit;
      colors[c + 2] = colors[c + 5] = near.b * lit;
    }
    geo.attributes.position!.needsUpdate = true;
    geo.attributes.color!.needsUpdate = true;
  };
  return { field, step };
}

function initMascot(): void {
  const canvas = document.getElementById('mascot-canvas') as HTMLCanvasElement | null;
  const hero = document.getElementById('hero');
  if (!canvas || !hero) return;
  const marked = canvas as HTMLCanvasElement & { __mounted?: boolean };
  if (marked.__mounted) return;

  // Compact mode (the small popup / lock hero): cap DPR and framerate so the scene stays
  // snappy in the popup, and pull the camera in for a tighter frame. Full mode (the roomy
  // onboarding hero) keeps the higher quality.
  const compact = hero.dataset.mascot === 'compact';

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: !compact, alpha: true, powerPreference: 'low-power' });
  } catch {
    return; // no WebGL -> leave the static-logo fallback in place
  }
  marked.__mounted = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, compact ? 1.25 : 2));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
  // Looking down on the ship at ~30 degrees: high enough to show the broad flat deck the
  // design is about and to make a yaw sweep read as the nose swinging round the compass,
  // low enough that the canted tail fins still stand up against the background.
  const camY = compact ? 6.6 : 7.8, camZ = compact ? 11.4 : 13.5;
  camera.position.set(0, camY, camZ);
  camera.lookAt(0, 0, 0);
  const sinTilt = camY / Math.hypot(camY, camZ);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = 0.24;

  scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x0a0d13, 0.5));
  const key = new THREE.DirectionalLight(0xffffff, 1.25); key.position.set(-6, 10, 7); scene.add(key);
  const rim = new THREE.DirectionalLight(COLORS.hazard, 1.15); rim.position.set(5, -2, -7); scene.add(rim);

  const { model, parts } = buildShip();
  // One wireframe shell over the whole ship, for the "hologram" pulse.
  const wireMat = new THREE.MeshBasicMaterial({
    color: COLORS.holo, wireframe: true, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  for (const geo of parts) model.add(new THREE.Mesh(geo, wireMat));

  // Three nested frames so the ship banks around its OWN long axis (inner z-roll) while
  // yawing and pitching in world space: pitch(outer) -> yaw(mid) -> bank(inner).
  const pitchGroup = new THREE.Group();
  const yawGroup = new THREE.Group();
  const bankGroup = new THREE.Group();
  bankGroup.add(model);
  // The streak field is a CHILD of the ship's own frame, so the stars always run along the
  // heading the ship is pointing: turn the ship and the whole flight direction turns with
  // it. Dropped under prefers-reduced-motion (the onboarding loader already refuses to
  // inject the mascot at all in that case; this keeps the popup honest too).
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const streaks = reduced ? null : buildStreaks(compact ? 14 : 24, compact ? 16 : 26, compact ? 34 : 46);
  if (streaks) bankGroup.add(streaks.field);
  yawGroup.add(bankGroup);
  pitchGroup.add(yawGroup);
  pitchGroup.scale.setScalar(compact ? 0.38 : 0.46);
  scene.add(pitchGroup);

  // interaction state
  let targetYaw = 0, yaw = 0, pitch = 0, targetPitch = 0, bank = 0, targetBank = 0;
  let lastMove = -10;
  const clock = new THREE.Clock();
  // Track the pointer anywhere within the surface (the whole popup / onboarding page), so
  // the ship keeps flying toward you while you move over the wallet controls below it.
  // The pointer's offset from the hero centre is read as a bearing on the ship's own
  // ground plane, which is what gives the unclamped, full-circle turn.
  const onPointer = (e: PointerEvent) => {
    const r = hero.getBoundingClientRect();
    const sx = (e.clientX - (r.left + r.width / 2)) / (Math.max(window.innerWidth, r.width) / 2);
    const sy = (e.clientY - (r.top + r.height / 2)) / (Math.max(window.innerHeight, r.height) / 2);
    targetYaw = Math.atan2(sx * sinTilt, sy);
    targetPitch = 0.14 - Math.min(1, Math.hypot(sx, sy)) * 0.22; // noses down to reach out
    lastMove = clock.getElapsedTime();
  };
  window.addEventListener('pointermove', onPointer, { passive: true });
  window.addEventListener('pointerleave', () => { lastMove = -10; });

  function resize(): void {
    const w = hero!.clientWidth, h = hero!.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(hero);
  resize();

  let ready = false;
  let lastFrame = 0;
  const minFrameGap = compact ? 1 / 32 : 0; // cap the popup to ~32fps; onboarding runs free
  function tick(): void {
    requestAnimationFrame(tick);
    const t = clock.getElapsedTime();
    if (minFrameGap && t - lastFrame < minFrameGap) return;
    const dt = Math.min(0.05, t - lastFrame); // clamped: a backgrounded tab must not jump
    lastFrame = t;
    const idle = t - lastMove > 1.1;
    if (idle) {
      targetYaw = t * 0.4; // slow sweep round the compass
      targetPitch = Math.sin(t * 0.55) * 0.1;
      targetBank = Math.sin(t * 0.4) * 0.26;
    }
    // Shortest-arc damping on an unclamped angle: the turn never snaps as it wraps past
    // +/-pi, and the ship banks into whichever way it is actually turning.
    const step = Math.atan2(Math.sin(targetYaw - yaw), Math.cos(targetYaw - yaw)) * 0.09;
    yaw += step;
    if (!idle) targetBank = THREE.MathUtils.clamp(-step * 7, -0.5, 0.5);
    pitch += (targetPitch - pitch) * 0.07;
    bank += (targetBank - bank) * 0.07;
    yawGroup.rotation.y = yaw;
    pitchGroup.rotation.x = pitch;
    bankGroup.rotation.z = bank;
    pitchGroup.position.y = idle ? Math.sin(t * 1.3) * 0.3 : 0; // gentle bob

    // "changing": the holographic wireframe pulses, strongest when idle
    wireMat.opacity = (idle ? 0.24 : 0.08) * (0.5 + 0.5 * Math.sin(t * 1.8));
    streaks?.step(dt);

    renderer.render(scene, camera);
    if (!ready) { ready = true; hero!.classList.add('webgl-ready'); }
  }
  requestAnimationFrame(tick);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initMascot);
else initMascot();
