import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import {
  assessChainClaim, canonicalChainName, defaultPayloadKind, eip681Uri,
  isLocalEndpoint, qrMatrix, qrSvg, receivePayload,
} from '../src/receive';
import type { Hex, NetworkConfig } from '../src/shared';

const ADDRESS = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266') as Hex;
const net = (over: Partial<NetworkConfig> = {}): NetworkConfig =>
  ({ id: 'n', name: 'Ethereum Mainnet', chainId: '0x1', rpcUrl: 'https://ethereum-rpc.publicnode.com', symbol: 'ETH', ...over });

/** Decode a matrix with an INDEPENDENT decoder, so the QR is proved to scan correctly. */
function decode(matrix: boolean[][], scale = 4, quiet = 4): string | null {
  const span = (matrix.length + quiet * 2) * scale;
  const data = new Uint8ClampedArray(span * span * 4).fill(255); // white
  for (let row = 0; row < matrix.length; row += 1) {
    for (let col = 0; col < matrix.length; col += 1) {
      if (!matrix[row]![col]) continue;
      for (let y = 0; y < scale; y += 1) {
        for (let x = 0; x < scale; x += 1) {
          const px = (((row + quiet) * scale + y) * span + (col + quiet) * scale + x) * 4;
          data[px] = 0; data[px + 1] = 0; data[px + 2] = 0;
        }
      }
    }
  }
  return jsQR(data, span, span)?.data ?? null;
}

describe('the payload a scanner receives', () => {
  it('builds an EIP-681 URI with the chain id in DECIMAL, as the spec requires', () => {
    expect(eip681Uri(ADDRESS, '0x1')).toBe(`ethereum:${ADDRESS}@1`);
    expect(eip681Uri(ADDRESS, '0x7a69')).toBe(`ethereum:${ADDRESS}@31337`);
    expect(eip681Uri(ADDRESS, '0x2105')).toBe(`ethereum:${ADDRESS}@8453`);
  });

  it('offers a bare address as the other form', () => {
    expect(receivePayload('address', ADDRESS, '0x1')).toBe(ADDRESS);
  });

  it('keeps the address checksummed in both forms, so a scanner gets it exactly', () => {
    expect(receivePayload('eip681', ADDRESS, '0x1')).toContain(ADDRESS);
    expect(receivePayload('address', ADDRESS, '0x1')).toBe(ADDRESS);
  });
});

describe('the generated code actually scans', () => {
  it('round-trips an EIP-681 payload through an independent decoder', () => {
    const payload = eip681Uri(ADDRESS, '0x1');
    expect(decode(qrMatrix(payload))).toBe(payload);
  });

  it('round-trips a bare address', () => {
    expect(decode(qrMatrix(ADDRESS))).toBe(ADDRESS);
  });

  it('round-trips a long chain id, which needs a bigger symbol', () => {
    const payload = eip681Uri(ADDRESS, '0x7a69');
    const matrix = qrMatrix(payload);
    expect(matrix.length).toBeGreaterThanOrEqual(21);
    expect(decode(matrix)).toBe(payload);
  });

  it('renders as self-contained SVG with a quiet zone and no external reference', () => {
    const svg = qrSvg(qrMatrix(ADDRESS));
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).not.toMatch(/href|url\(|<image/);
    // viewBox must exceed the module count by twice the quiet zone.
    const [, span] = /viewBox="0 0 (\d+) \d+"/.exec(svg)!;
    expect(Number(span)).toBe(qrMatrix(ADDRESS).length + 4);
  });
});

describe('whether the chain id means what a scanner will think', () => {
  it('says nothing when the endpoint is the public chain it claims', () => {
    const claim = assessChainClaim(net());
    expect(claim.diverges).toBe(false);
    expect(defaultPayloadKind(claim)).toBe('eip681');
  });

  it('flags a fork that reports a public chain id', () => {
    const claim = assessChainClaim(net({ rpcUrl: 'https://fork.example.com/rpc/abc' }), 21_000_000);
    expect(claim.isFork).toBe(true);
    expect(claim.canonicalName).toBe('Ethereum Mainnet');
    expect(claim.diverges).toBe(true);
    // The safer form is chosen for the user: a bare address asserts no chain at all.
    expect(defaultPayloadKind(claim)).toBe('address');
  });

  it('flags a local endpoint claiming a public chain id', () => {
    expect(assessChainClaim(net({ rpcUrl: 'http://127.0.0.1:8545' })).diverges).toBe(true);
  });

  it('does NOT nag about a local chain using its own chain id', () => {
    // Chain 31337 is nobody's public network, so claiming it misleads no one.
    const claim = assessChainClaim(net({ name: 'Local Anvil', chainId: '0x7a69', rpcUrl: 'http://127.0.0.1:8545' }));
    expect(claim.isLocalEndpoint).toBe(true);
    expect(claim.canonicalName).toBeUndefined();
    expect(claim.diverges).toBe(false);
    expect(defaultPayloadKind(claim)).toBe('eip681');
  });

  it('does not treat a user\'s own mainnet node as a divergence', () => {
    // A private RPC provider is still mainnet; only fork evidence or a local host counts.
    expect(assessChainClaim(net({ rpcUrl: 'https://my-node.example.com/eth' })).diverges).toBe(false);
  });

  it('recognises loopback and private ranges, not public hosts', () => {
    for (const url of ['http://127.0.0.1:8545', 'http://localhost:8545', 'http://192.168.1.9:8545', 'http://10.0.0.4:8545']) {
      expect(isLocalEndpoint(url), url).toBe(true);
    }
    for (const url of ['https://ethereum-rpc.publicnode.com', 'https://example.com/rpc']) {
      expect(isLocalEndpoint(url), url).toBe(false);
    }
  });

  it('knows the catalog mainnets but not testnets', () => {
    expect(canonicalChainName('0x1')).toBe('Ethereum Mainnet');
    expect(canonicalChainName('0x2105')).toBe('Base');
    expect(canonicalChainName('0xaa36a7')).toBeUndefined(); // Sepolia is a testnet
    expect(canonicalChainName('0x7a69')).toBeUndefined();
  });
});
