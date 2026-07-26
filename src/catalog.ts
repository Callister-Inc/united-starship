import type { Hex } from './shared';

// A bundled catalog of common EVM networks and ERC-20 tokens with local logos, so the
// wallet feels familiar (MetaMask-style) out of the box. This is a convenience layer,
// NOT an allowlist: the "add a custom / fork network" and "add any token" paths stay
// first-class, and nothing here is ever used to block or restrict what the user adds.
// Logos are bundled under logos/{networks,tokens}/*.svg (MV3 CSP forbids remote images).

export interface CatalogNetwork {
  key: string;
  name: string;
  chainId: Hex;
  symbol: string;
  rpcUrl: string;
  explorer: string;
  logo: string; // path under the extension root, e.g. logos/networks/ethereum.svg
  testnet?: boolean;
}

export interface CatalogToken {
  key: string;
  chainId: Hex; // the network this token's address belongs to
  address: Hex;
  symbol: string;
  name: string;
  decimals: number;
  logo: string;
}

// Public, well-known default RPCs. The user can always point a network at their own fork
// RPC instead (a local node, a fork endpoint, or their own provider); these are just sensible defaults.
export const NETWORK_CATALOG: CatalogNetwork[] = [
  { key: 'ethereum', name: 'Ethereum Mainnet', chainId: '0x1', symbol: 'ETH', rpcUrl: 'https://ethereum-rpc.publicnode.com', explorer: 'https://etherscan.io', logo: 'logos/networks/ethereum.svg' },
  { key: 'sepolia', name: 'Sepolia', chainId: '0xaa36a7', symbol: 'ETH', rpcUrl: 'https://ethereum-sepolia-rpc.publicnode.com', explorer: 'https://sepolia.etherscan.io', logo: 'logos/networks/sepolia.svg', testnet: true },
  { key: 'polygon', name: 'Polygon', chainId: '0x89', symbol: 'POL', rpcUrl: 'https://polygon-bor-rpc.publicnode.com', explorer: 'https://polygonscan.com', logo: 'logos/networks/polygon.svg' },
  { key: 'arbitrum', name: 'Arbitrum One', chainId: '0xa4b1', symbol: 'ETH', rpcUrl: 'https://arbitrum-one-rpc.publicnode.com', explorer: 'https://arbiscan.io', logo: 'logos/networks/arbitrum.svg' },
  { key: 'optimism', name: 'OP Mainnet', chainId: '0xa', symbol: 'ETH', rpcUrl: 'https://optimism-rpc.publicnode.com', explorer: 'https://optimistic.etherscan.io', logo: 'logos/networks/optimism.svg' },
  { key: 'base', name: 'Base', chainId: '0x2105', symbol: 'ETH', rpcUrl: 'https://base-rpc.publicnode.com', explorer: 'https://basescan.org', logo: 'logos/networks/base.svg' },
  { key: 'bnb', name: 'BNB Smart Chain', chainId: '0x38', symbol: 'BNB', rpcUrl: 'https://bsc-rpc.publicnode.com', explorer: 'https://bscscan.com', logo: 'logos/networks/bnb.svg' },
  { key: 'avalanche', name: 'Avalanche C-Chain', chainId: '0xa86a', symbol: 'AVAX', rpcUrl: 'https://avalanche-c-chain-rpc.publicnode.com', explorer: 'https://snowtrace.io', logo: 'logos/networks/avalanche.svg' },
  // Monad: chain IDs, RPCs and explorers per the official docs
  // (https://docs.monad.xyz/developer-essentials/network-information); both were confirmed
  // live with eth_chainId -> 0x8f (143) and 0x279f (10143).
  { key: 'monad', name: 'Monad Mainnet', chainId: '0x8f', symbol: 'MON', rpcUrl: 'https://rpc.monad.xyz', explorer: 'https://monadvision.com', logo: 'logos/networks/monad.svg' },
  { key: 'monad-testnet', name: 'Monad Testnet', chainId: '0x279f', symbol: 'MON', rpcUrl: 'https://testnet-rpc.monad.xyz', explorer: 'https://testnet.monadvision.com', logo: 'logos/networks/monad-testnet.svg', testnet: true },
];

// Canonical Ethereum-mainnet ERC-20 addresses. On a mainnet fork these resolve directly;
// on a plain (non-forked) chain they simply won't have code and show no balance.
export const TOKEN_CATALOG: CatalogToken[] = [
  { key: 'usdc', chainId: '0x1', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', name: 'USD Coin', decimals: 6, logo: 'logos/tokens/usdc.svg' },
  { key: 'usdt', chainId: '0x1', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', symbol: 'USDT', name: 'Tether USD', decimals: 6, logo: 'logos/tokens/usdt.svg' },
  { key: 'dai', chainId: '0x1', address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', symbol: 'DAI', name: 'Dai Stablecoin', decimals: 18, logo: 'logos/tokens/dai.svg' },
  { key: 'weth', chainId: '0x1', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', symbol: 'WETH', name: 'Wrapped Ether', decimals: 18, logo: 'logos/tokens/weth.svg' },
  { key: 'wbtc', chainId: '0x1', address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', symbol: 'WBTC', name: 'Wrapped BTC', decimals: 8, logo: 'logos/tokens/wbtc.svg' },
  { key: 'link', chainId: '0x1', address: '0x514910771AF9Ca656af840dff83E8264EcF986CA', symbol: 'LINK', name: 'Chainlink', decimals: 18, logo: 'logos/tokens/link.svg' },
  { key: 'uni', chainId: '0x1', address: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', symbol: 'UNI', name: 'Uniswap', decimals: 18, logo: 'logos/tokens/uni.svg' },
  { key: 'aave', chainId: '0x1', address: '0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9', symbol: 'AAVE', name: 'Aave', decimals: 18, logo: 'logos/tokens/aave.svg' },
  { key: '1inch', chainId: '0x1', address: '0x111111111117dC0aa78b770fA6A738034120C302', symbol: '1INCH', name: '1inch Network', decimals: 18, logo: 'logos/tokens/1inch.svg' },
  // stETH rebases: balanceOf() returns a share-derived amount that grows as staking rewards
  // accrue, so this balance can change with no transfer in the account's history. Nothing
  // special is needed here - src/token.ts re-reads balanceOf() live on every refresh and
  // caches nothing, so the figure shown is correct as of that read.
  { key: 'steth', chainId: '0x1', address: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', symbol: 'stETH', name: 'Lido Staked Ether', decimals: 18, logo: 'logos/tokens/steth.svg' },
];

// Spender labels for the approvals inspector. This list is deliberately tiny and holds
// only canonical, universally published contract addresses (verifiable by their EIP-55
// checksum and any block explorer). Labels are never guessed or inferred: an approval to
// an address that is not in here shows its raw address, exactly as granted. Addresses are
// matched on any chain because these deployments are address-identical across chains
// (Permit2, by CREATE2) or are being inspected on a fork of the chain they live on.
export interface KnownSpender {
  address: Hex;
  label: string;
}

export const KNOWN_SPENDERS: KnownSpender[] = [
  { address: '0x000000000022D473030F116dDEE9F6B43aC78BA3', label: 'Uniswap Permit2' },
  { address: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D', label: 'Uniswap V2 Router 02' },
  { address: '0xE592427A0AEce92De3Edee1F18E0157C05861564', label: 'Uniswap V3 SwapRouter' },
  { address: '0xDef1C0ded9bec7F1a1670819833240f027b25EfF', label: '0x Exchange Proxy' },
];

/**
 * A label for a spender address, or undefined when it is unknown - in which case the UI
 * must show the raw address rather than inventing a name. Catalog tokens are labelled too,
 * since a token contract appearing as a spender is worth naming (e.g. WETH).
 */
export function knownSpenderLabel(address: string): string | undefined {
  const needle = address.toLowerCase();
  const known = KNOWN_SPENDERS.find((entry) => entry.address.toLowerCase() === needle);
  if (known) return known.label;
  const token = TOKEN_CATALOG.find((entry) => entry.address.toLowerCase() === needle);
  return token ? `${token.symbol} token contract` : undefined;
}

export function catalogTokensForChain(chainId: string): CatalogToken[] {
  return TOKEN_CATALOG.filter((token) => token.chainId.toLowerCase() === chainId.toLowerCase());
}

// A logo for an arbitrary chainId if it matches a catalog network (used to badge custom
// networks/forks that happen to share a common chain ID).
export function networkLogoForChain(chainId: string): string | undefined {
  return NETWORK_CATALOG.find((network) => network.chainId.toLowerCase() === chainId.toLowerCase())?.logo;
}
