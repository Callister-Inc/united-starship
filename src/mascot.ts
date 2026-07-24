// UnSafe Wallet 3D mascot: a pixel/voxel brain-hammer (AI brain + dev hammer).
// Lazy-loaded (bundled as its own mascot.js) and mounted onto the onboarding/lock
// hero only when WebGL is available; the static logo is the fallback.
//
// Behaviour (per the brand references):
//  - CURSOR-FOLLOW: while the pointer is over the hero the mascot orients to face it
//    (damped + clamped), the signature interaction.
//  - ROTATE + CHANGE (idle): when the pointer is away it slowly spins and its glowing
//    wireframe "hologram" overlay pulses in and out over the solid chrome voxels.
//  - Ambient floating pixel cubes drift and tumble around it.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const COLORS = {
  steelHi: 0xdfe9f5,
  steel: 0x9fb0c4,
  steelLo: 0x64748a,
  groove: 0x2f3947,
  hazard: 0xffc400,
  wood: 0x8a5a2b,   // wooden hammer handle
  woodLo: 0x6a4320, // handle shadow / grain
  holo: 0x8fd4ff,   // cool holographic wireframe (matches the steel/cyan reference)
};

type Vox = { x: number; y: number; z: number; color: number };

// Wrinkle field: high on a gyrus (ridge), low in a sulcus (fold). Two hemispheres
// mirrored across x, so it reads as a brain rather than a smooth blob.
function wrinkle(x: number, y: number, z: number): number {
  const hemi = Math.abs(x); // mirror the pattern on each hemisphere
  return 0.5 * Math.sin(hemi * 2.1 + Math.sin(z * 1.6) * 1.4)
       + 0.5 * Math.sin(z * 2.0 + y * 1.0 + 0.6);
}

function buildVoxels(): { steel: Vox[]; wood: Vox[]; hazard: Vox[] } {
  const steel: Vox[] = [];
  const wood: Vox[] = [];
  const hazard: Vox[] = [];
  // Brain / hammer head: a bumpy, lobed body that TAPERS toward the top into a
  // pointy, triangular apex (wide striking base, narrow crown), with a central
  // fissure and recessed gyri, sitting above the handle.
  const rx = 4.6, ry = 3.5, rz = 3.9, cy = 2.2;
  for (let x = -rx; x <= rx; x++) {
    for (let y = -ry; y <= ry; y++) {
      for (let z = -rz; z <= rz; z++) {
        const ny = y / ry;
        const taper = 1 - 0.44 * Math.max(0, ny); // shrink width toward the crown
        const ex = x / (rx * taper), ey = ny, ez = z / (rz * taper);
        const r2 = ex * ex + ey * ey + ez * ez;
        if (r2 > 1.25) continue;
        const w = wrinkle(x, y, z);            // [-1, 1]
        const surfR = 1 + 0.14 * w;            // bump the surface out on ridges
        if (r2 > surfR * surfR) continue;      // outside the bumpy skin
        const isSurface = r2 > 0.46;
        const sulcus = isSurface && w < -0.05;                        // a fold
        const fissure = isSurface && Math.abs(x) < 0.75 && y > -ry * 0.15; // central cleft
        const groove = sulcus || fissure;
        let color = COLORS.steel;
        if (groove) color = COLORS.groove;
        else if (isSurface && y > 0.3 && x - z < 0.5) color = COLORS.steelHi;
        else if (y < -1.2) color = COLORS.steelLo;
        // recess groove cubes inward along the surface normal to carve real folds;
        // the central fissure is recessed harder so the two hemispheres read.
        let px = x, py = y, pz = z;
        if (groove) {
          const depth = fissure ? 1.15 : 0.72;
          const nl = Math.hypot(ex, ey, ez) || 1;
          px -= (ex / nl) * depth; py -= (ey / nl) * depth; pz -= (ez / nl) * depth;
        }
        steel.push({ x: px, y: py + cy, z: pz, color });
      }
    }
  }
  // Handle: a chunky 2x2 wooden column with a hazard grip band, clearly below the head.
  for (let y = -1; y >= -6; y--) {
    for (const hx of [-0.5, 0.5]) {
      for (const hz of [-0.5, 0.5]) {
        const band = y === -3 || y === -4;
        if (band) hazard.push({ x: hx, y: y + cy, z: hz, color: COLORS.hazard });
        else wood.push({ x: hx, y: y + cy, z: hz, color: (hx > 0 || hz > 0) ? COLORS.woodLo : COLORS.wood });
      }
    }
  }
  return { steel, wood, hazard };
}

function instanced(voxels: Vox[], material: THREE.Material, cube: THREE.BoxGeometry): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(cube, material, voxels.length);
  const m = new THREE.Matrix4();
  const c = new THREE.Color();
  voxels.forEach((v, i) => {
    m.makeTranslation(v.x, v.y, v.z);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c.setHex(v.color));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

function initMascot(): void {
  const canvas = document.getElementById('mascot-canvas') as HTMLCanvasElement | null;
  const hero = document.getElementById('hero');
  if (!canvas || !hero) return;
  const marked = canvas as HTMLCanvasElement & { __mounted?: boolean };
  if (marked.__mounted) return;

  // Compact mode (the small popup / lock hero): cap DPR and framerate so the scene stays
  // snappy in the popup, and pull the camera in a touch for a tighter frame. Full mode
  // (the roomy onboarding hero) keeps the higher quality.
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
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
  camera.position.set(0, 0.6, compact ? 13.5 : 15.5);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;

  scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x0a0d13, 0.7));
  const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(5, 8, 9); scene.add(key);
  const rim = new THREE.DirectionalLight(COLORS.hazard, 1.4); rim.position.set(-6, -1, -5); scene.add(rim);

  const cube = new THREE.BoxGeometry(0.96, 0.96, 0.96);
  const { steel, wood, hazard } = buildVoxels();
  const steelMat = new THREE.MeshStandardMaterial({ metalness: 0.9, roughness: 0.32 });
  const woodMat = new THREE.MeshStandardMaterial({ metalness: 0.05, roughness: 0.85 }); // matte wood
  const hazardMat = new THREE.MeshStandardMaterial({ color: COLORS.hazard, metalness: 0.35, roughness: 0.45, emissive: COLORS.hazard, emissiveIntensity: 0.35 });
  const wireMat = new THREE.MeshBasicMaterial({ color: COLORS.holo, wireframe: true, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false });

  const model = new THREE.Group();
  const steelMesh = instanced(steel, steelMat, cube);
  const woodMesh = instanced(wood, woodMat, cube);
  const hazardMesh = instanced(hazard, hazardMat, cube);
  const wireCube = new THREE.BoxGeometry(0.96, 0.96, 0.96);
  const wireMesh = instanced([...steel, ...wood, ...hazard], wireMat, wireCube);
  model.add(steelMesh, woodMesh, hazardMesh, wireMesh);
  model.scale.setScalar(0.74); // 20% smaller than the previous framing
  scene.add(model);

  // interaction state
  let targetYaw = 0, targetPitch = 0, yaw = 0, pitch = 0;
  let lastMove = -10;
  const clock = new THREE.Clock();
  // Track the pointer anywhere within the surface (the whole popup / onboarding page),
  // orienting the mascot toward the cursor relative to the hero's centre - so it follows
  // you even while you move over the wallet controls below it, not just over the canvas.
  const onPointer = (e: PointerEvent) => {
    const r = hero.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const nx = (e.clientX - cx) / (Math.max(window.innerWidth, r.width) / 2);
    const ny = (e.clientY - cy) / (Math.max(window.innerHeight, r.height) / 2);
    targetYaw = THREE.MathUtils.clamp(nx, -1.4, 1.4) * 0.7;
    targetPitch = THREE.MathUtils.clamp(ny, -1.4, 1.4) * 0.4;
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
  let lastFrame = -1;
  const minFrameGap = compact ? 1 / 32 : 0; // cap the popup to ~32fps; onboarding runs free
  function tick(): void {
    requestAnimationFrame(tick);
    const t = clock.getElapsedTime();
    if (minFrameGap && t - lastFrame < minFrameGap) return;
    lastFrame = t;
    const idle = t - lastMove > 1.1;
    let tYaw = targetYaw, tPitch = targetPitch;
    if (idle) { tYaw = t * 0.5; tPitch = Math.sin(t * 0.7) * 0.14; } // rotate when untouched
    // shortest-path damping for continuous yaw
    yaw += Math.sin(tYaw - yaw) * 0.06 + (idle ? 0.006 : 0);
    pitch += (tPitch - pitch) * 0.08;
    model.rotation.y = yaw;
    model.rotation.x = pitch;
    model.position.y = 0.4 + (idle ? Math.sin(t * 1.5) * 0.22 : 0); // gentle bob

    // "changing": the holographic wireframe pulses, strongest when idle
    wireMat.opacity = (idle ? 0.5 : 0.18) * (0.5 + 0.5 * Math.sin(t * 1.8));

    renderer.render(scene, camera);
    if (!ready) { ready = true; hero!.classList.add('webgl-ready'); }
  }
  requestAnimationFrame(tick);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initMascot);
else initMascot();
