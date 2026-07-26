// Generates the bundled network + token logo catalog used by the wallet UI.
//
// The extension's MV3 CSP forbids remote images, so every chain/token mark must
// ship locally as a self-contained SVG. These are the standard, widely-recognized
// marks for common EVM networks and ERC-20 tokens, drawn as inline vector shapes
// (no <image>, no external hrefs, no <script>, no web fonts) on a brand-color disc
// with a high-contrast glyph. Each file is a flat, crisp mark that stays legible
// down to ~20px.
//
// Every letter glyph ($, ₮, D, ₿, U) is drawn as geometry, never <text>, so it
// renders identically on every machine regardless of installed fonts.
//
// Run: node scripts/make-catalog-logos.mjs
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// --- primitives ----------------------------------------------------------

// Fixed 32x32 canvas; width/height must match the viewBox exactly.
const svg = (inner) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">${inner}</svg>\n`;

// Full brand-color disc, inscribed in the canvas (r=16 spans 0..32 exactly).
const disc = (fill) => `<circle cx="16" cy="16" r="16" fill="${fill}"/>`;

// Vertices of a regular hexagon. flatTop=true puts points at left/right and flat
// edges top/bottom (the Chainlink / Polygon orientation).
function hexPoints(cx, cy, r, flatTop = true) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i + (flatTop ? 0 : 30));
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

// A diamond (square rotated 45°) with points up/down/left/right.
function diamond(cx, cy, d) {
  const f = (n) => Number(n.toFixed(2));
  return `<polygon points="${cx},${f(cy - d)} ${f(cx + d)},${cy} ${cx},${f(cy + d)} ${f(cx - d)},${cy}"/>`;
}

// A "cushion": a four-cornered shape whose sides bow outwards from the chord but stay
// flatter than a circle - halfway between a diamond and a disc. `rot` turns the whole
// shape; `bulge` is the quadratic control radius as a fraction of `r` (1 ≈ the corner
// radius; lower flattens the sides, higher rounds them towards a circle).
function cushion(cx, cy, r, rot = 0, bulge = 0.93) {
  const f = (n) => Number(n.toFixed(2));
  const at = (deg, radius) => {
    const a = (Math.PI / 180) * (deg + rot);
    return [f(cx + radius * Math.cos(a)), f(cy + radius * Math.sin(a))];
  };
  const [sx, sy] = at(-90, r);
  let d = `M${sx} ${sy}`;
  for (let i = 0; i < 4; i++) {
    const [qx, qy] = at(-90 + 45 + i * 90, r * bulge);
    const [px, py] = at(-90 + 90 + i * 90, r);
    d += `Q${qx} ${qy} ${px} ${py}`;
  }
  return `${d}Z`;
}

// --- shared glyphs -------------------------------------------------------

// Ethereum logomark: the six official facets (native 256x417 coords) scaled and
// centered into the disc. Left facets solid white, right + inner facets dimmed so
// the classic faceted 3-D diamond reads. Reused by ethereum, sepolia and weth.
function ethDiamond() {
  return (
    `<g transform="translate(9.24 5) scale(0.0528)" fill="#fff">` +
    `<polygon fill-opacity=".62" points="127.96 0 125.17 9.5 125.17 285.17 127.96 287.96 255.92 212.32"/>` +
    `<polygon points="127.96 0 0 212.32 127.96 287.96 127.96 154.16"/>` +
    `<polygon fill-opacity=".62" points="127.96 312.19 126.39 314.11 126.39 412.31 127.96 416.91 256 236.59"/>` +
    `<polygon points="127.96 416.91 127.96 312.19 0 236.59"/>` +
    `<polygon fill-opacity=".4" points="127.96 287.96 255.92 212.32 127.96 154.16"/>` +
    `<polygon fill-opacity=".62" points="0 212.32 127.96 287.96 127.96 154.16"/>` +
    `</g>`
  );
}

// --- network glyphs ------------------------------------------------------

// Two interlocking hexagon outlines that read as the Polygon "gem".
function polygonGem() {
  return (
    `<g fill="none" stroke="#fff" stroke-width="1.9" stroke-linejoin="round">` +
    `<polygon points="${hexPoints(13, 13, 5.4)}"/>` +
    `<polygon points="${hexPoints(19, 19, 5.4)}"/>` +
    `</g>`
  );
}

// Arbitrum "A": a peaked mark split down the middle - left leg Arbitrum-blue,
// right leg white - with a triangular counter near the apex (even-odd holes).
function arbitrumA() {
  return (
    `<path fill="#28a0f0" fill-rule="evenodd" d="M16 7 16 25.5 7.7 25.5Z M16 13 12.4 21.5 16 21.5Z"/>` +
    `<path fill="#fff" fill-rule="evenodd" d="M16 7 24.3 25.5 16 25.5Z M16 13 16 21.5 19.6 21.5Z"/>`
  );
}

// Optimism: a clean white "O" ring (annulus).
function optimismO() {
  return `<circle cx="16" cy="16" r="9" fill="#fff"/><circle cx="16" cy="16" r="5.6" fill="#ff0420"/>`;
}

// Base: a white ring with a squared ~90° notch bitten out of the left side.
function baseRing() {
  return (
    `<circle cx="16" cy="16" r="9.4" fill="#fff"/>` +
    `<circle cx="16" cy="16" r="5" fill="#0052ff"/>` +
    `<rect x="2.5" y="9.9" width="8.6" height="12.2" fill="#0052ff"/>`
  );
}

// BNB / Binance: a center square-diamond with four satellites (N/S/E/W).
function bnbCluster() {
  const d = 3.3, s = 6.6;
  return (
    `<g fill="#fff">` +
    diamond(16, 16, d) +
    diamond(16, 16 - s, d) +
    diamond(16, 16 + s, d) +
    diamond(16 - s, 16, d) +
    diamond(16 + s, 16, d) +
    `</g>`
  );
}

// Avalanche "A": a white mountain triangle with a small off-center triangular
// notch cut from the base (disc color shows through), via an even-odd hole.
function avalancheA() {
  return `<path fill="#fff" fill-rule="evenodd" d="M16 6.5 26 25.5 6 25.5Z M12.6 21 15.3 25.5 9.9 25.5Z"/>`;
}

// Monad: the mark is a near-circular "cushion" with a smaller cushion-shaped counter
// rotated ~15° inside it. On our brand-colour disc the counter reads as a white tilted
// lozenge, which is the silhouette people recognise. Shared by mainnet and testnet.
function monadCushion() {
  return `<path fill="#fff" d="${cushion(16, 16, 9.5, 15)}"/>`;
}

// --- token glyphs --------------------------------------------------------

// "$": a vertical bar behind an S-curve, both stroked/filled white.
function dollarSign() {
  return (
    `<rect x="15.05" y="7.4" width="1.9" height="17.2" rx="0.9" fill="#fff"/>` +
    `<path fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" ` +
    `d="M19.4 12.4C19.4 10.4 17.4 9.6 15.2 10 13 10.4 11.6 11.9 11.6 13.7 11.6 15.4 13 16.2 15.3 16.7 ` +
    `18.6 17.4 20.4 18.1 20.4 20.1 20.4 22 18.4 22.9 16.1 22.5 13.8 22 12.4 20.6 12.4 18.7"/>`
  );
}

// Tether ₮: a top bar, a vertical stem, and a shorter cross-bar on the stem.
function tetherT() {
  return (
    `<g fill="#fff">` +
    `<rect x="8" y="8.3" width="16" height="2.8" rx="0.4"/>` +
    `<rect x="14.6" y="8.3" width="2.8" height="15.8" rx="0.4"/>` +
    `<rect x="11.4" y="14" width="9.2" height="2.4" rx="0.4"/>` +
    `</g>`
  );
}

// DAI / MakerDAO: a white "D" (even-odd counter) with a horizontal bar crossing
// through it and protruding past both sides.
function daiD() {
  return (
    `<g fill="#fff">` +
    `<path fill-rule="evenodd" d="M10.5 8.2 15.5 8.2A7.6 7.6 0 0 1 15.5 23.4L10.5 23.4Z ` +
    `M13 11.2 15.5 11.2A4.4 4.4 0 0 1 15.5 20.4L13 20.4Z"/>` +
    `<rect x="6.8" y="14.6" width="18.4" height="2.8" rx="0.4"/>` +
    `</g>`
  );
}

// Bitcoin ₿ (for wrapped BTC): a stroked "B" with two bowls plus the two vertical
// ticks above and below the stem.
function bitcoinB() {
  return (
    `<g fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M12.7 8.9V23.1"/>` +
    `<path d="M12.7 9.5H16A3 2.9 0 0 1 16 15.6H12.7"/>` +
    `<path d="M12.7 16H16.6A3.5 3.4 0 0 1 16.6 23H12.7"/>` +
    `<path d="M14.9 6.8V9M14.9 23V25.2"/>` +
    `</g>`
  );
}

// Chainlink: a white flat-top hexagon with three disc-color seams meeting at the
// center to hint at the isometric "cube".
function chainlinkHex() {
  return (
    `<polygon points="${hexPoints(16, 16, 8.8)}" fill="#fff"/>` +
    `<g stroke="#2a5ada" stroke-width="1.4" stroke-linecap="round">` +
    `<line x1="16" y1="16" x2="11.6" y2="8.38"/>` +
    `<line x1="16" y1="16" x2="20.4" y2="8.38"/>` +
    `<line x1="16" y1="16" x2="16" y2="23.62"/>` +
    `</g>`
  );
}

// Uniswap: a clean rounded white "U", stroked.
function uniU() {
  return `<path fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" d="M11 9.5V15A5 5 0 0 0 21 15V9.5"/>`;
}

// Aave "ghost": a white dome with a scalloped bottom edge and two round eyes
// filled with the disc gradient.
function aave() {
  return (
    `<defs><linearGradient id="ag" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="#B6509E"/><stop offset="1" stop-color="#2EBAC6"/>` +
    `</linearGradient></defs>` +
    `<circle cx="16" cy="16" r="16" fill="url(#ag)"/>` +
    `<path fill="#fff" d="M9 14A7 7 0 0 1 23 14L23 21.5Q20.67 24.5 18.33 21.5Q16 24.5 13.67 21.5Q11.33 24.5 9 21.5Z"/>` +
    `<circle cx="13" cy="13.6" r="1.7" fill="url(#ag)"/>` +
    `<circle cx="19" cy="13.6" r="1.7" fill="url(#ag)"/>`
  );
}

// 1inch: the unicorn head in profile, facing left - a white angular head wedge with a
// horn above it and one red mane sweep behind. Kept to three big shapes so the silhouette
// survives at 22px; the yellow eye is the one small detail that sells it.
function oneInchUnicorn() {
  return (
    // mane: a crescent sweeping over the poll and down behind the neck (drawn first, so
    // the head sits on top of its inner edge)
    `<path fill="#D82122" d="M12 5.5A11.2 11.2 0 0 1 24.8 22.9L21.3 21.1A7.4 7.4 0 0 0 14.7 8.7Z"/>` +
    // horn: a slim spike off the brow, pointing up and left
    `<polygon fill="#fff" points="13,12.6 6.6,5.4 15,10.4"/>` +
    // head: a long wedge, mass at the upper right, muzzle tapering to the lower left
    `<polygon fill="#fff" points="7.2,20.2 11,15.2 14.2,11.6 17.6,10.4 20.4,13.6 20,18.8 16.4,21.8 10.8,23.4"/>` +
    // the underside of the muzzle, one plane darker so the jaw still reads at 22px
    `<polygon fill="#94A6C4" points="7.2,20.2 10.8,23.4 16.4,21.8 13.4,19.4"/>` +
    `<circle cx="15.2" cy="14.6" r="0.95" fill="#F5CB0E"/>` +
    `<circle cx="9.5" cy="20.1" r="0.65" fill="#1B314F"/>`
  );
}

// Lido stETH: the Lido drop - an Ethereum-style pyramid over a round-bottomed body,
// split by a centre ridge into lighter and darker facets (the same faceting idiom as
// the Ethereum diamond above).
function lidoDrop() {
  return (
    `<g fill="#fff">` +
    // upper pyramid, left facet solid / right facet dimmed
    `<polygon points="16,4 10.6,13.4 16,15.4"/>` +
    `<polygon fill-opacity=".62" points="16,4 21.4,13.4 16,15.4"/>` +
    // lower body: a chevron top edge closing into a round bottom
    `<path d="M16 17.6 9.6 14.6A8.37 8.37 0 0 0 16 28.37Z"/>` +
    `<path fill-opacity=".62" d="M16 17.6 22.4 14.6A8.37 8.37 0 0 1 16 28.37Z"/>` +
    `</g>`
  );
}

// --- catalog -------------------------------------------------------------

const NETWORKS = {
  ethereum: disc('#627EEA') + ethDiamond(),
  sepolia: disc('#5A4B8A') + ethDiamond(),
  polygon: disc('#8247E5') + polygonGem(),
  arbitrum: disc('#213147') + arbitrumA(),
  optimism: disc('#FF0420') + optimismO(),
  base: disc('#0052FF') + baseRing(),
  bnb: disc('#F3BA2F') + bnbCluster(),
  avalanche: disc('#E84142') + avalancheA(),
  monad: disc('#836EF9') + monadCushion(),
  // Testnet reuses the mainnet glyph on a muted disc, the same way sepolia mutes the
  // Ethereum blue - so the switcher reads "same chain, test network" at a glance.
  'monad-testnet': disc('#5B4E9A') + monadCushion(),
};

const TOKENS = {
  usdc: disc('#2775CA') + dollarSign(),
  usdt: disc('#26A17B') + tetherT(),
  dai: disc('#F5AC37') + daiD(),
  weth: disc('#E6437E') + ethDiamond(),
  // wbtc: r=15 orange fill with a thin darker ring (r=16 underlay).
  wbtc: `<circle cx="16" cy="16" r="16" fill="#5a5564"/><circle cx="16" cy="16" r="15" fill="#f7931a"/>` + bitcoinB(),
  link: disc('#2A5ADA') + chainlinkHex(),
  uni: disc('#FF007A') + uniU(),
  aave: aave(),
  // 1inch's own square is near-black (#0E121B), which would vanish against the popup's
  // dark surface, so the disc uses the mark's body navy instead.
  '1inch': disc('#1B314F') + oneInchUnicorn(),
  steth: disc('#00A3FF') + lidoDrop(),
};

// --- write ---------------------------------------------------------------

const groups = [
  ['public/logos/networks', NETWORKS],
  ['public/logos/tokens', TOKENS],
];

for (const [dir, set] of groups) {
  const abs = resolve(root, dir);
  await mkdir(abs, { recursive: true });
  for (const [name, inner] of Object.entries(set)) {
    const file = resolve(abs, `${name}.svg`);
    await writeFile(file, svg(inner));
    const { size } = await stat(file);
    console.log(`wrote ${dir}/${name}.svg (${size} bytes)`);
  }
}
