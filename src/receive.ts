import qrcode from 'qrcode-generator';
import { NETWORK_CATALOG } from './catalog';
import type { Hex, NetworkConfig } from './shared';

// Receive: show the active account as a scannable code.
//
// Encoding is deliberately offered in two forms. EIP-681 (`ethereum:0x…@<chainId>`) carries
// the chain as well as the address, which is what a modern mobile wallet wants. A bare
// address is what older or simpler scanners understand. The UI always says which one the
// visible code carries, because the difference matters to whoever is scanning.
//
// Everything here is local: the matrix is computed in-process and drawn as inline SVG. No
// QR service, no remote image - that would leak the receiving address to a third party and
// would not survive the extension CSP anyway.

export type QrPayloadKind = 'eip681' | 'address';

/**
 * EIP-681 payment URI. Only the chain-scoped address form is produced - no amount, no
 * function call - because that is what "receive" means here.
 */
export function eip681Uri(address: Hex, chainId: Hex): string {
  // EIP-681 writes the chain id in decimal; our networks carry it as hex.
  return `ethereum:${address}@${BigInt(chainId).toString(10)}`;
}

export function receivePayload(kind: QrPayloadKind, address: Hex, chainId: Hex): string {
  return kind === 'eip681' ? eip681Uri(address, chainId) : address;
}

/**
 * The QR matrix, as a boolean grid. Error correction level M is the usual choice for an
 * address: comfortably robust on a screen without inflating the module count.
 */
export function qrMatrix(payload: string): boolean[][] {
  const qr = qrcode(0, 'M'); // 0 = pick the smallest version that fits
  qr.addData(payload);
  qr.make();
  const size = qr.getModuleCount();
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => qr.isDark(row, col)));
}

/**
 * Inline SVG for a matrix. One path of rectangles: no images, no external references, so it
 * renders under `img-src 'self' data:` and prints/scales cleanly.
 */
export function qrSvg(matrix: boolean[][], options: { quiet?: number; light?: string; dark?: string } = {}): string {
  const quiet = options.quiet ?? 2; // quiet zone in modules; scanners need some margin
  const size = matrix.length;
  const span = size + quiet * 2;
  let path = '';
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (matrix[row]![col]) path += `M${col + quiet} ${row + quiet}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${span} ${span}" shape-rendering="crispEdges" role="img">`
    + `<rect width="${span}" height="${span}" fill="${options.light ?? '#ffffff'}"/>`
    + `<path d="${path}" fill="${options.dark ?? '#000000'}"/></svg>`;
}

// --- is this endpoint really the chain it claims? -------------------------

/**
 * A chain id does NOT identify a chain: a fork reports 1 while being something else
 * entirely. That is a live hazard on this screen specifically, because an EIP-681 QR saying
 * `@1` tells a scanning mobile wallet "Ethereum mainnet", and someone could send real funds
 * on mainnet believing they were funding a fork.
 *
 * We cannot prove an endpoint is the chain it claims. What we can do is spot concrete
 * evidence that it is NOT, and say so where it matters.
 */
export interface ChainClaim {
  /** The public network the bundled catalog knows for this chain id, if any. */
  canonicalName?: string;
  /** The node reported a fork point: this is definitively a fork of that chain. */
  isFork: boolean;
  /** The endpoint is a loopback/private host, which a public chain's RPC is not. */
  isLocalEndpoint: boolean;
  /**
   * True when a scanner would be told a well-known public chain, but the evidence says this
   * endpoint is not it. This is the only case that warrants a warning.
   */
  diverges: boolean;
}

const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|.*\.local)$/i;

export function isLocalEndpoint(rpcUrl: string): boolean {
  try {
    return LOCAL_HOST.test(new URL(rpcUrl).hostname);
  } catch {
    return false;
  }
}

/** The public chain the bundled catalog associates with this chain id, if it knows one. */
export function canonicalChainName(chainId: Hex): string | undefined {
  const match = NETWORK_CATALOG.find((entry) => entry.chainId.toLowerCase() === chainId.toLowerCase() && !entry.testnet);
  return match?.name;
}

export function assessChainClaim(network: NetworkConfig, forkBlock?: number): ChainClaim {
  const canonicalName = canonicalChainName(network.chainId);
  const isFork = forkBlock !== undefined;
  const local = isLocalEndpoint(network.rpcUrl);
  return {
    ...(canonicalName ? { canonicalName } : {}),
    isFork,
    isLocalEndpoint: local,
    // Only warn with evidence, and only when the claim would actually mislead: a chain id a
    // scanner recognises as a public network, reached through something that demonstrably
    // is not that network. A private chain id on a local node misleads nobody.
    diverges: Boolean(canonicalName) && (isFork || local),
  };
}

/** The safer default: where the claim diverges, a bare address cannot assert a chain at all. */
export function defaultPayloadKind(claim: ChainClaim): QrPayloadKind {
  return claim.diverges ? 'address' : 'eip681';
}
