// Generates the Mjolnir brand system: a pixel/voxel brain-hammer emblem plus
// the store promo tile and marquee lockup. The emblem is computed on a 32x32 voxel
// grid (crisp at 128px) from geometry: a chrome brain (ellipse + sine-carved gyri,
// directional shading) forms the striking head of a hammer; a steel handle with
// hazard-amber grip bands drops below.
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
  groove: '#2A3342',  // brain groove / outline
  hazard: '#FFC400',  // hazard amber accent
  hazardLo: '#D89A00',
  handle: '#8A5A2B',  // wooden handle core (matches the 3D mascot's wood: 0x8a5a2b)
  handleHi: '#A06E38', // sunlit grain highlight
  handleLo: '#6A4320', // handle shadow / grain (matches the mascot's woodLo: 0x6a4320)
};

const N = 32;

function buildGrid() {
  const grid = Array.from({ length: N }, () => Array(N).fill(null));
  const set = (x, y, c) => { if (x >= 0 && x < N && y >= 0 && y < N && c) grid[y][x] = c; };

  // hammer handle (drawn first, brain overlaps on top). Cylindrical wood shading:
  // shadow on both edges, a sunlit grain highlight just inside the left edge.
  const handleShade = { 14: PALETTE.handleLo, 15: PALETTE.handleHi, 16: PALETTE.handle, 17: PALETTE.handleLo };
  for (let y = 15; y <= 28; y++) for (let x = 14; x <= 17; x++) {
    set(x, y, handleShade[x]);
  }
  for (const by of [18, 19, 23, 24]) for (let x = 14; x <= 17; x++) set(x, by, (x === 17 ? PALETTE.hazardLo : PALETTE.hazard));
  set(14, 28, null); set(17, 28, null);

  // brain / hammer head (ellipse, flat bottom = striking face)
  const cx = 15.5, cy = 9.6, rx = 11.2, ry = 7.4, flatBottom = 15;
  const inHead = (x, y) => {
    const nx = (x + 0.5 - cx) / rx, ny = (y + 0.5 - cy) / ry;
    if (y + 0.5 > flatBottom) return false;
    return nx * nx + ny * ny <= 1;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (!inHead(x, y)) continue;
    const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
    const light = -dx * 0.55 - dy * 0.95;
    let c = PALETTE.steel;
    if (light > 0.5) c = PALETTE.steelHi; else if (light < -0.35) c = PALETTE.steelLo;
    set(x, y, c);
  }
  for (const [sx, sy] of [[11, 4], [12, 4], [13, 4], [10, 5], [11, 5], [12, 5], [14, 3]]) if (inHead(sx, sy)) set(sx, sy, PALETTE.steelHi);

  // gyri grooves (interior only) so it reads as a brain
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (!inHead(x, y)) continue;
    if (!inHead(x - 1, y) || !inHead(x + 1, y) || !inHead(x, y - 1) || !inHead(x, y + 1)) continue;
    const wave = Math.sin(x * 0.95 + Math.cos(y * 0.8) * 1.7 + y * 0.5);
    const centralFold = Math.abs(x + 0.5 - cx) < 0.9 && y < flatBottom - 1;
    if (wave > 0.82 || centralFold) set(x, y, PALETTE.groove);
  }
  for (let x = 0; x < N; x++) if (inHead(x, flatBottom - 1)) set(x, flatBottom - 1, PALETTE.steelLo);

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
  <text x="${tx}" y="${H / 2 - subSize}" font-family="'Helvetica Neue',Arial,sans-serif" font-weight="800" font-size="${titleSize}" fill="#F4F8FD" letter-spacing="-1"><tspan fill="${PALETTE.hazard}">M</tspan>jolnir</text>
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
await writeFile(resolve(root, 'public/brand/promo-440x280.svg'), promoSVG(440, 280, { emblem: 118, title: 30, sub: 15, gap: 20, ex: 26, subtitle: 'Dev wallet for forked chains', chipText: '⚠ TEST KEYS ONLY', chipW: 168 }) + '\n');
await writeFile(resolve(root, 'public/brand/marquee-1400x560.svg'), promoSVG(1400, 560, { emblem: 300, title: 92, sub: 28, gap: 66, ex: 110, subtitle: 'Guardrail-free dev wallet for local and forked chains', chipText: '⚠ TEST KEYS ONLY - never import real funds', chipW: 640 }) + '\n');
console.log('wrote public/icon.svg, public/brand/{mark,promo-440x280,marquee-1400x560}.svg');
