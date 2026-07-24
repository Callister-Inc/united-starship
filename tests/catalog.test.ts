import { getAddress, isAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { NETWORK_CATALOG, TOKEN_CATALOG, catalogTokensForChain, networkLogoForChain } from '../src/catalog';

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

  it('filters tokens by chain and finds catalog logos by chain', () => {
    expect(catalogTokensForChain('0x1').length).toBeGreaterThanOrEqual(5);
    expect(catalogTokensForChain('0x999')).toHaveLength(0);
    expect(networkLogoForChain('0x1')).toBe('logos/networks/ethereum.svg');
    expect(networkLogoForChain('0xdead')).toBeUndefined();
  });
});
