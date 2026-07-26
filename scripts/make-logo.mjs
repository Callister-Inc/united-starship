// Generates the United Star Ship brand system: the pixel starship emblem plus the store
// promo tile and marquee lockup. The emblem is the SAME ship as the 3D mascot in
// src/mascot.ts, drawn from the same outlines - a broad flat delta hull, wings whose tips
// angle up, twin canted tail fins, an amber cockpit and twin amber exhausts - rasterised
// top-down onto a 32x32 pixel grid so it stays crisp at 128px and still reads at 16px.
// The ship is original geometry for this project and is not modelled on any franchise ship.
// Run: node scripts/make-logo.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// --- brand palette -------------------------------------------------------
export const PALETTE = {
  void0: '#0D1119',   // deepest background
  void1: '#1B2230',   // tile top
  steelHi: '#EAF2FB', // chrome highlight
  steel: '#9FB0C4',   // steel mid
  steelLo: '#5A6B80', // steel shadow
  groove: '#2A3342',  // outline, panel lines, recessed plating
  hazard: '#FFC400',  // hazard amber accent: cockpit glass, exhaust plumes
  hazardLo: '#D89A00',
};

const N = 32;

// --- the ship, in its own model units (x = beam, z = length, nose at +z) ----------------
// These are the same outlines the 3D mascot is built from (src/mascot.ts), so the static
// mark and the animated hero are one ship seen two ways.
const HULL = [[0, 11], [2.6, 9.0], [5.0, 5.2], [7.2, 1.6], [8.6, -1.2], [8.6, -6], [5, -8],
  [2.4, -5.2], [0, -3.4], [-2.4, -5.2], [-5, -8], [-8.6, -6], [-8.6, -1.2], [-7.2, 1.6],
  [-5.0, 5.2], [-2.6, 9.0]];
// wingtips as they project from above once hinged up (they foreshorten a little)
const TIP_R = [[8.6, -1.2], [11.9, -3.4], [11.6, -5.8], [8.6, -6]];
const SPINE = [[0, 9.0], [1.35, 5.4], [1.65, -1.4], [1.05, -6.4], [-1.05, -6.4], [-1.65, -1.4], [-1.35, 5.4]];
const CANOPY = [[0, 8.2], [0.95, 6.2], [0.8, 4.8], [-0.8, 4.8], [-0.95, 6.2]];
// a canted fin, seen from above: it leans outboard, so its top edge sits outboard of its root
const FIN_R = [[5.4, -1.2], [5.4, -4.8], [7.4, -4.4], [7.4, -1.6]];
const HATCH_R = [[2.1, 2.6], [4.3, -0.4], [4.0, -1.9], [2.1, -0.8]];
const CHINE_R = [[1.5, 7.8], [3.0, 4.2], [2.6, 3.6], [1.4, 7.2]];
const EXHAUST_R = [[1.9, -5.6], [4.3, -5.6], [4.3, -7.2], [1.9, -7.2]];

const mirror = (poly) => poly.map(([x, z]) => [-x, z]);
// model space -> the 32x32 pixel grid: the ship fills the tile edge to edge with a 1px
// margin for the dark outline the emblem gets at the end.
const gx = (x) => 15.5 + x * (14.9 / 12);
const gy = (z) => 3.4 + (11 - z) * (25 / 19);

function inside(poly, px, py) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    const ax = gx(xi), ay = gy(zi), bx = gx(xj), by = gy(zj);
    if ((ay > py) !== (by > py) && px < ax + ((py - ay) / (by - ay)) * (bx - ax)) hit = !hit;
  }
  return hit;
}

function buildGrid() {
  const grid = Array.from({ length: N }, () => Array(N).fill(null));
  const paint = (poly, color) => {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      if (inside(poly, x + 0.5, y + 0.5)) grid[y][x] = color;
    }
  };

  // hull deck, then the parts that sit on it, in draw order
  for (const poly of [HULL, mirror(HULL)]) paint(poly, PALETTE.steel);
  for (const poly of [TIP_R, mirror(TIP_R)]) paint(poly, PALETTE.steelHi);

  // directional shading: light from the upper left. The starboard (right) half of the deck
  // drops to the shadow tone, and the port leading edge catches the highlight.
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (grid[y][x] !== PALETTE.steel) continue;
    if (x > 15 && !inside(HULL, x + 0.5, y + 0.5)) grid[y][x] = PALETTE.steelLo;
    else if (x > 17) grid[y][x] = PALETTE.steelLo;
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (!grid[y][x] || grid[y][x] === PALETTE.steelHi) continue;
    const edgeLeft = !grid[y][x - 1] || !(grid[y - 1] && grid[y - 1][x - 1]);
    if (edgeLeft && x < 16) grid[y][x] = PALETTE.steelHi;
  }

  // panel detail, fins, spine, then the two amber accents last so nothing overpaints them
  for (const poly of [HATCH_R, mirror(HATCH_R), CHINE_R, mirror(CHINE_R)]) paint(poly, PALETTE.groove);
  for (const poly of [FIN_R, mirror(FIN_R)]) paint(poly, PALETTE.steelHi);
  paint(SPINE, PALETTE.steel);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (grid[y][x] === PALETTE.steel && inside(SPINE, x + 0.5, y + 0.5) && x <= 15) grid[y][x] = PALETTE.steelHi;
  }
  for (const poly of [EXHAUST_R, mirror(EXHAUST_R)]) paint(poly, PALETTE.hazardLo);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (grid[y][x] === PALETTE.hazardLo && x < 16) grid[y][x] = PALETTE.hazard;
  }
  paint(CANOPY, PALETTE.hazard);

  // 1px dark outline around the emblem
  const snap = grid.map((r) => r.slice());
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (snap[y][x]) continue;
    const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ax, ay]) => snap[y + ay] && snap[y + ay][x + ax]);
    if (near) grid[y][x] = PALETTE.groove;
  }
  return grid;
}

const GRID = buildGrid();

// emblem rects at a given scale/offset (grid units -> user units)
function emblemRects(scale = 1, ox = 0, oy = 0) {
  const out = [];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const c = GRID[y][x];
    if (c) out.push(`<rect x="${(ox + x * scale).toFixed(2)}" y="${(oy + y * scale).toFixed(2)}" width="${(scale * 1.03).toFixed(2)}" height="${(scale * 1.03).toFixed(2)}" fill="${c}"/>`);
  }
  return out.join('');
}

const defs = `
  <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${PALETTE.void1}"/>
    <stop offset="1" stop-color="${PALETTE.void0}"/>
  </linearGradient>
  <radialGradient id="glow" cx="0.5" cy="0.3" r="0.62">
    <stop offset="0" stop-color="${PALETTE.hazard}" stop-opacity="0.18"/>
    <stop offset="1" stop-color="${PALETTE.hazard}" stop-opacity="0"/>
  </radialGradient>`;

// --- app icon (rounded tile) ---------------------------------------------
function iconSVG() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${N} ${N}" width="512" height="512" shape-rendering="crispEdges">
  <defs>${defs}</defs>
  <rect width="${N}" height="${N}" rx="7" fill="url(#tile)"/>
  <rect width="${N}" height="${N}" rx="7" fill="url(#glow)"/>
  ${emblemRects(1)}
</svg>`;
}

// --- horizontal lockup: emblem + wordmark (for hero + marquee) -----------
// hazard caution stripes on the far right edge
function stripes(x, y, w, h, id) {
  return `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6"/></clipPath>
  <g clip-path="url(#${id})">${Array.from({ length: 24 }, (_, i) => `<rect x="${x - h + i * 18}" y="${y}" width="9" height="${h}" transform="skewX(-20)" fill="${PALETTE.hazard}" opacity="0.9"/>`).join('')}</g>`;
}

function promoSVG(W, H, opts = {}) {
  const emblemPx = opts.emblem ?? 150;       // emblem drawn area in px
  const scale = emblemPx / N;
  const ex = opts.ex ?? 44, ey = (H - emblemPx) / 2 - (opts.eyAdj ?? 0);
  const tx = ex + emblemPx + (opts.gap ?? 40);
  const titleSize = opts.title ?? 62;
  const subSize = opts.sub ?? 23;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <defs>${defs}
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#141A25"/>
      <stop offset="0.6" stop-color="#0E121A"/>
      <stop offset="1" stop-color="#0A0D13"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <rect x="0" y="0" width="8" height="${H}" fill="${PALETTE.hazard}"/>
  ${emblemRects(scale, ex, ey)}
  <text x="${tx}" y="${H / 2 - subSize}" font-family="'Helvetica Neue',Arial,sans-serif" font-weight="800" font-size="${titleSize}" fill="#F4F8FD" letter-spacing="-1"><tspan fill="${PALETTE.hazard}">U</tspan>nited Star Ship</text>
  <text x="${tx + 2}" y="${H / 2 + Math.round(subSize * 0.5)}" font-family="'Helvetica Neue',Arial,sans-serif" font-weight="600" font-size="${subSize}" fill="#9DB0C6">${opts.subtitle ?? 'Guardrail-free dev wallet for forked-chain testing'}</text>
  ${opts.chip === false ? '' : `<g transform="translate(${tx + 2}, ${H / 2 + subSize + 14})">
    <rect width="${opts.chipW ?? 300}" height="${Math.round(subSize * 1.5)}" rx="7" fill="#241A00" stroke="${PALETTE.hazard}" stroke-opacity="0.5"/>
    <text x="12" y="${Math.round(subSize * 1.05)}" font-family="'Helvetica Neue',Arial,sans-serif" font-weight="700" font-size="${Math.round(subSize * 0.95)}" fill="${PALETTE.hazard}">${opts.chipText ?? '⚠ TEST KEYS ONLY - never fund it'}</text>
  </g>`}
</svg>`;
}

// --- write files ---------------------------------------------------------
const icon = iconSVG();
await writeFile(resolve(root, 'public/icon.svg'), icon + '\n');
await mkdir(resolve(root, 'public/brand'), { recursive: true });
await writeFile(resolve(root, 'public/brand/mark.svg'), icon + '\n');
await writeFile(resolve(root, 'public/brand/promo-440x280.svg'), promoSVG(440, 280, { emblem: 112, title: 25, sub: 13.5, gap: 18, ex: 24, subtitle: 'Dev wallet for forked chains', chipText: '⚠ TEST KEYS ONLY', chipW: 168 }) + '\n');
await writeFile(resolve(root, 'public/brand/marquee-1400x560.svg'), promoSVG(1400, 560, { emblem: 300, title: 78, sub: 28, gap: 66, ex: 110, subtitle: 'Guardrail-free dev wallet for local and forked chains', chipText: '⚠ TEST KEYS ONLY - never import real funds', chipW: 640 }) + '\n');
console.log('wrote public/icon.svg, public/brand/{mark,promo-440x280,marquee-1400x560}.svg');
