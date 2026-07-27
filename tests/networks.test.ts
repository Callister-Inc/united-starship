import { describe, expect, it } from 'vitest';
import { NETWORK_CATALOG } from '../src/catalog';
import {
  activeRpcUrl,
  addRpcUrl,
  applyNetworkEdit,
  backfillCatalogKeys,
  isCustomised,
  migrateStoredNetwork,
  networkDefaults,
  removeRpcUrl,
  resetNetwork,
  resolveNetwork,
  selectRpcUrl,
  storedFromCatalog,
  validateNetworkEdit,
  type StoredNetwork,
} from '../src/networks';

const ETHEREUM = NETWORK_CATALOG.find((entry) => entry.key === 'ethereum')!;
const catalogNetwork = () => storedFromCatalog('n1', ETHEREUM);
const custom = (): StoredNetwork => ({
  id: 'n2', name: 'My fork', chainId: '0x1', symbol: 'ETH',
  rpcUrls: ['http://127.0.0.1:8545'], activeRpcUrl: 'http://127.0.0.1:8545',
});

describe('resolving a stored network', () => {
  it('resolves a catalog network entirely from the shipped defaults', () => {
    expect(resolveNetwork(catalogNetwork())).toMatchObject({
      name: ETHEREUM.name, chainId: ETHEREUM.chainId, symbol: ETHEREUM.symbol,
      rpcUrl: ETHEREUM.rpcUrl, rpcUrls: [ETHEREUM.rpcUrl], catalogKey: 'ethereum',
    });
  });

  it('resolves a purely custom network to itself', () => {
    expect(resolveNetwork(custom())).toMatchObject({ name: 'My fork', rpcUrl: 'http://127.0.0.1:8545' });
    expect(resolveNetwork(custom()).catalogKey).toBeUndefined();
  });

  it('migrates the pre-list single rpcUrl shape', () => {
    const legacy = { id: 'n3', name: 'Old', chainId: '0x1', symbol: 'ETH', rpcUrl: 'http://127.0.0.1:8545' } as unknown as StoredNetwork;
    expect(migrateStoredNetwork(legacy).rpcUrls).toEqual(['http://127.0.0.1:8545']);
    expect(resolveNetwork(legacy).rpcUrl).toBe('http://127.0.0.1:8545');
  });

  it('falls back to the first endpoint when the selected one is gone', () => {
    const stored: StoredNetwork = { ...custom(), rpcUrls: ['http://a.invalid', 'http://b.invalid'], activeRpcUrl: 'http://gone.invalid' };
    expect(activeRpcUrl(stored)).toBe('http://a.invalid');
  });
});

describe('editing network scalars', () => {
  it('edits a bundled catalog network, keeping the catalog as its default', () => {
    const edited = applyNetworkEdit(catalogNetwork(), { name: 'Ethereum (my node)', symbol: 'ETH2' });
    expect(resolveNetwork(edited)).toMatchObject({ name: 'Ethereum (my node)', symbol: 'ETH2' });
    expect(networkDefaults(edited)).toMatchObject({ name: ETHEREUM.name, symbol: ETHEREUM.symbol });
    expect(isCustomised(edited)).toBe(true);
  });

  it('leaves untouched fields tracking the catalog, so a shipped correction still lands', () => {
    const edited = applyNetworkEdit(catalogNetwork(), { name: 'My Ethereum' });
    expect(edited.edited).toEqual(['name']);
    // Simulate the wallet shipping a different symbol later: the untouched field follows it,
    // and the edited one does not.
    const shipped = { ...edited, symbol: 'STALE' };
    expect(resolveNetwork(shipped).symbol).toBe(ETHEREUM.symbol);
    expect(resolveNetwork(shipped).name).toBe('My Ethereum');
  });

  it('un-marks a field that is set back to the shipped value', () => {
    const edited = applyNetworkEdit(catalogNetwork(), { name: 'Mine' });
    const restored = applyNetworkEdit(edited, { name: ETHEREUM.name });
    expect(restored.edited).toBeUndefined();
    expect(isCustomised(restored)).toBe(false);
  });

  it('resets a catalog network back to everything the wallet shipped', () => {
    let stored = applyNetworkEdit(catalogNetwork(), { name: 'Mine', chainId: '999' });
    stored = addRpcUrl(stored, 'http://127.0.0.1:8545');
    stored = selectRpcUrl(stored, 'http://127.0.0.1:8545');
    expect(isCustomised(stored)).toBe(true);

    const reset = resetNetwork(stored);
    expect(isCustomised(reset)).toBe(false);
    expect(resolveNetwork(reset)).toMatchObject({ name: ETHEREUM.name, chainId: ETHEREUM.chainId, rpcUrl: ETHEREUM.rpcUrl });
    expect(reset.rpcUrls).toEqual([ETHEREUM.rpcUrl]);
    expect(reset.id).toBe('n1'); // the identity survives, so the active-network pointer holds
  });

  it('has no default to reset a custom network to, and says so', () => {
    expect(() => resetNetwork(custom())).toThrow(/not from the bundled catalog/i);
    expect(isCustomised(custom())).toBe(false);
  });

  it('validates what it is given', () => {
    expect(validateNetworkEdit({ chainId: '1' }).chainId).toBe('0x1');
    expect(validateNetworkEdit({ chainId: '0x89' }).chainId).toBe('0x89');
    expect(() => validateNetworkEdit({ chainId: 'abc' })).toThrow();
    expect(() => validateNetworkEdit({ name: '   ' })).toThrow(/name/i);
    expect(() => validateNetworkEdit({ symbol: '' })).toThrow(/symbol/i);
    expect(() => validateNetworkEdit({ explorer: 'ftp://x.invalid' })).toThrow(/http/i);
    // An explorer is optional, so clearing it is a legitimate edit.
    expect(validateNetworkEdit({ explorer: '' }).explorer).toBe('');
    expect(applyNetworkEdit(catalogNetwork(), { explorer: '' }).explorer).toBeUndefined();
  });
});

describe('the RPC list', () => {
  it('adds endpoints and refuses a duplicate', () => {
    const stored = addRpcUrl(catalogNetwork(), 'http://127.0.0.1:8545');
    expect(stored.rpcUrls).toEqual([ETHEREUM.rpcUrl, 'http://127.0.0.1:8545']);
    expect(() => addRpcUrl(stored, 'http://127.0.0.1:8545')).toThrow(/already/i);
    expect(() => addRpcUrl(stored, 'not a url')).toThrow();
    expect(() => addRpcUrl(stored, 'ftp://x.invalid')).toThrow(/http/i);
  });

  it('normalises an added endpoint the same way the provider path does', () => {
    expect(addRpcUrl(custom(), 'https://rpc.example.com/').rpcUrls).toContain('https://rpc.example.com');
  });

  it('selects which endpoint is in use, and resolving follows it', () => {
    let stored = addRpcUrl(catalogNetwork(), 'http://127.0.0.1:8545');
    expect(resolveNetwork(stored).rpcUrl).toBe(ETHEREUM.rpcUrl);
    stored = selectRpcUrl(stored, 'http://127.0.0.1:8545');
    expect(resolveNetwork(stored).rpcUrl).toBe('http://127.0.0.1:8545');
    expect(() => selectRpcUrl(stored, 'http://nope.invalid')).toThrow(/not on this network/i);
  });

  it('never leaves a network with zero endpoints', () => {
    expect(() => removeRpcUrl(catalogNetwork(), ETHEREUM.rpcUrl)).toThrow(/at least one/i);
  });

  it('falls back to another endpoint when the selected one is removed', () => {
    let stored = addRpcUrl(catalogNetwork(), 'http://127.0.0.1:8545');
    stored = selectRpcUrl(stored, 'http://127.0.0.1:8545');
    expect(resolveNetwork(stored).rpcUrl).toBe('http://127.0.0.1:8545');
    stored = removeRpcUrl(stored, 'http://127.0.0.1:8545');
    expect(stored.rpcUrls).toEqual([ETHEREUM.rpcUrl]);
    expect(resolveNetwork(stored).rpcUrl).toBe(ETHEREUM.rpcUrl);
  });

  it('keeps the other endpoints when a non-selected one goes', () => {
    let stored = addRpcUrl(catalogNetwork(), 'http://a.invalid');
    stored = addRpcUrl(stored, 'http://b.invalid');
    stored = removeRpcUrl(stored, 'http://a.invalid');
    expect(stored.rpcUrls).toEqual([ETHEREUM.rpcUrl, 'http://b.invalid']);
    expect(resolveNetwork(stored).rpcUrl).toBe(ETHEREUM.rpcUrl);
  });

  it('tracks whether the list still matches the shipped one', () => {
    const added = addRpcUrl(catalogNetwork(), 'http://127.0.0.1:8545');
    expect(added.rpcsEdited).toBe(true);
    expect(isCustomised(added)).toBe(true);
    // Removing it again puts the list back, so there is nothing left to reset.
    const back = removeRpcUrl(added, 'http://127.0.0.1:8545');
    expect(back.rpcsEdited).toBeUndefined();
    expect(isCustomised(back)).toBe(false);
  });
});

describe('backfilling catalog provenance', () => {
  it('recognises an entry added from the catalog before overrides existed', () => {
    const legacy = { id: 'x', name: 'Ethereum Mainnet', chainId: ETHEREUM.chainId, symbol: 'ETH', rpcUrl: ETHEREUM.rpcUrl } as unknown as StoredNetwork;
    const { networks, changed } = backfillCatalogKeys([legacy]);
    expect(changed).toBe(true);
    expect(networks[0]?.catalogKey).toBe('ethereum');
    expect(isCustomised(networks[0]!)).toBe(false);
  });

  it('leaves a network already pointed at the user\'s own node genuinely custom', () => {
    // Same chain ID as mainnet, different endpoint: that is a fork, not the catalog entry.
    const fork = { id: 'x', name: 'Fork', chainId: ETHEREUM.chainId, symbol: 'ETH', rpcUrl: 'http://127.0.0.1:8545' } as unknown as StoredNetwork;
    const { networks, changed } = backfillCatalogKeys([fork]);
    expect(changed).toBe(false);
    expect(networks[0]?.catalogKey).toBeUndefined();
  });

  it('is idempotent', () => {
    const once = backfillCatalogKeys([catalogNetwork()]);
    expect(once.changed).toBe(false);
  });
});
