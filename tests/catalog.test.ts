import { getAddress, isAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { KNOWN_SPENDERS, NETWORK_CATALOG, TOKEN_CATALOG, catalogTokensForChain, knownSpenderLabel, networkLogoForChain } from '../src/catalog';

// Catalog logo paths are extension-root-relative; on disk they live under public/, which
// scripts/build.mjs copies wholesale into dist/. Pulling them in as raw strings proves the
// file exists *and* that it is a self-contained SVG (MV3 CSP forbids remote images).
const bundledLogos = import.meta.glob('../public/logos/**/*.svg', { eager: true, query: '?raw', import: 'default' });

function expectBundledSvg(logo: string): void {
  const source = bundledLogos[`../public/${logo}`];
  expect(source, `missing bundled logo ${logo}`).toBeDefined();
  expect(source).toMatch(/^<svg[^>]*viewBox="0 0 32 32"/);
  // inline geometry only - no external reference of any kind (the xmlns namespace URI is
  // a declaration, not a fetch, so only real references are checked)
  expect(source).not.toMatch(/<(image|script|foreignObject|use)\b/);
  expect(source).not.toMatch(/\b(?:xlink:)?(?:href|src)\s*=/i);
  expect(source).not.toMatch(/url\(\s*['"]?https?:/i);
}

describe('network catalog', () => {
  it('has unique keys and chain IDs', () => {
    const keys = NETWORK_CATALOG.map((n) => n.key);
    expect(new Set(keys).size).toBe(keys.length);
    const chainIds = NETWORK_CATALOG.map((n) => n.chainId);
    expect(new Set(chainIds).size).toBe(chainIds.length);
    expect(NETWORK_CATALOG.length).toBeGreaterThanOrEqual(8);
  });

  it('uses well-formed hex chain IDs, https RPCs and explorers, and local logo paths', () => {
    for (const network of NETWORK_CATALOG) {
      expect(network.chainId).toMatch(/^0x[0-9a-f]+$/);
      expect(network.rpcUrl).toMatch(/^https:\/\//);
      expect(network.explorer).toMatch(/^https:\/\//);
      expect(network.symbol.length).toBeGreaterThan(0);
      expect(network.logo).toMatch(/^logos\/networks\/[a-z0-9-]+\.svg$/);
    }
  });

  it('includes the expected common networks', () => {
    const byChain = Object.fromEntries(NETWORK_CATALOG.map((n) => [n.chainId, n.name]));
    expect(byChain['0x1']).toBeDefined(); // Ethereum
    expect(byChain['0x89']).toBeDefined(); // Polygon
    expect(byChain['0xa4b1']).toBeDefined(); // Arbitrum One
    expect(byChain['0xa']).toBeDefined(); // OP Mainnet
    expect(byChain['0x2105']).toBeDefined(); // Base
    expect(byChain['0x38']).toBeDefined(); // BNB
    expect(byChain['0xa86a']).toBeDefined(); // Avalanche
    expect(byChain['0xaa36a7']).toBeDefined(); // Sepolia
  });

  it('ships Monad mainnet and testnet with their published parameters', () => {
    const mainnet = NETWORK_CATALOG.find((n) => n.key === 'monad');
    expect(mainnet).toMatchObject({
      name: 'Monad Mainnet',
      chainId: '0x8f', // 143
      symbol: 'MON',
      rpcUrl: 'https://rpc.monad.xyz',
      explorer: 'https://monadvision.com',
    });
    expect(mainnet?.testnet).toBeUndefined();

    const testnet = NETWORK_CATALOG.find((n) => n.key === 'monad-testnet');
    expect(testnet).toMatchObject({
      name: 'Monad Testnet',
      chainId: '0x279f', // 10143
      symbol: 'MON',
      rpcUrl: 'https://testnet-rpc.monad.xyz',
      testnet: true,
    });

    expect(Number(mainnet?.chainId)).toBe(143);
    expect(Number(testnet?.chainId)).toBe(10143);
  });

  it('bundles every network logo locally', () => {
    for (const network of NETWORK_CATALOG) expectBundledSvg(network.logo);
  });
});

describe('token catalog', () => {
  it('has unique keys and valid, checksummed mainnet addresses', () => {
    const keys = TOKEN_CATALOG.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const token of TOKEN_CATALOG) {
      expect(isAddress(token.address)).toBe(true);
      expect(getAddress(token.address)).toBe(token.address); // stored checksummed
      expect(token.decimals).toBeGreaterThanOrEqual(0);
      expect(token.decimals).toBeLessThanOrEqual(255);
      expect(token.logo).toMatch(/^logos\/tokens\/[a-z0-9-]+\.svg$/);
    }
  });

  it('exposes the canonical stablecoins and wrapped assets with correct decimals', () => {
    const bySymbol = Object.fromEntries(TOKEN_CATALOG.map((t) => [t.symbol, t]));
    expect(bySymbol.USDC).toMatchObject({ address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 });
    expect(bySymbol.USDT).toMatchObject({ decimals: 6 });
    expect(bySymbol.DAI).toMatchObject({ decimals: 18 });
    expect(bySymbol.WBTC).toMatchObject({ decimals: 8 });
    expect(bySymbol.WETH).toMatchObject({ decimals: 18 });
  });

  it('carries the verified 1INCH and Lido stETH mainnet contracts', () => {
    const bySymbol = Object.fromEntries(TOKEN_CATALOG.map((t) => [t.symbol, t]));
    expect(bySymbol['1INCH']).toMatchObject({
      chainId: '0x1',
      address: '0x111111111117dC0aa78b770fA6A738034120C302',
      name: '1inch Network',
      decimals: 18,
      logo: 'logos/tokens/1inch.svg',
    });
    expect(bySymbol.stETH).toMatchObject({
      chainId: '0x1',
      address: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84',
      name: 'Lido Staked Ether',
      decimals: 18,
      logo: 'logos/tokens/steth.svg',
    });
  });

  it('bundles every token logo locally', () => {
    for (const token of TOKEN_CATALOG) expectBundledSvg(token.logo);
  });

  it('keeps the known-spender list small, unique, and checksummed', () => {
    // The EIP-55 checksum is the integrity check on these hand-entered canonical addresses:
    // a single mistyped nibble would fail it rather than silently mislabel a spender.
    for (const spender of KNOWN_SPENDERS) {
      expect(isAddress(spender.address)).toBe(true);
      expect(getAddress(spender.address)).toBe(spender.address);
      expect(spender.label.length).toBeGreaterThan(0);
    }
    const addresses = KNOWN_SPENDERS.map((entry) => entry.address.toLowerCase());
    expect(new Set(addresses).size).toBe(addresses.length);
    expect(knownSpenderLabel('0x000000000022D473030F116dDEE9F6B43aC78BA3')).toBe('Uniswap Permit2');
    expect(knownSpenderLabel('0x0000000000000000000000000000000000000123')).toBeUndefined();
  });

  it('filters tokens by chain and finds catalog logos by chain', () => {
    expect(catalogTokensForChain('0x1').length).toBeGreaterThanOrEqual(5);
    expect(catalogTokensForChain('0x999')).toHaveLength(0);
    expect(networkLogoForChain('0x1')).toBe('logos/networks/ethereum.svg');
    expect(networkLogoForChain('0xdead')).toBeUndefined();
  });
});
