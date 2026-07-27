import { NETWORK_CATALOG, type CatalogNetwork } from './catalog';
import { assertRpcUrl, normalizeChainId, type Hex, type NetworkConfig } from './shared';

// Networks follow the MetaMask model: a network holds a LIST of RPC endpoints and the user
// picks which one is active. An RPC entry is immutable - you add one and remove one, you do
// not edit it in place - while the network itself (name, chain ID, symbol, explorer) IS
// editable, for the bundled catalog networks as much as for custom ones. Pointing "Ethereum
// Mainnet" at your own node or a fork is exactly what this wallet is for.
//
// The bundled catalog entry stays the DEFAULT and the reset target, and what the user does
// is stored separately from it:
//   - scalar fields record WHICH ones the user edited, so an untouched field keeps tracking
//     the catalog (a corrected symbol shipped later improves it) while an edited one is
//     never overwritten;
//   - the RPC list is stored whole, because a curated list of endpoints is deliberate and
//     must not be reshaped by a catalog update. Reset restores the shipped list.

/** Scalar fields the user may edit. The RPC list is handled separately - see above. */
export type NetworkField = 'name' | 'chainId' | 'symbol' | 'explorer';

export const NETWORK_FIELDS: NetworkField[] = ['name', 'chainId', 'symbol', 'explorer'];

/** What lives in `chrome.storage.local`. */
export interface StoredNetwork {
  id: string;
  /** Set when this network came from the bundled catalog; that entry is its default. */
  catalogKey?: string;
  name: string;
  chainId: Hex;
  symbol: string;
  explorer?: string;
  logo?: string;
  /** Scalar fields the user has explicitly set; everything else tracks the catalog. */
  edited?: NetworkField[];
  /** Every endpoint configured for this network. Never empty. */
  rpcUrls: string[];
  /** Which endpoint is in use. Falls back to the first when absent or stale. */
  activeRpcUrl?: string;
  /** The RPC list differs from the one the wallet shipped for this catalog network. */
  rpcsEdited?: boolean;
  /** Legacy single-endpoint field, migrated into `rpcUrls` on read. */
  rpcUrl?: string;
}

export function catalogNetworkByKey(key: string | undefined): CatalogNetwork | undefined {
  return key === undefined ? undefined : NETWORK_CATALOG.find((entry) => entry.key === key);
}

/** The endpoints the wallet ships for a catalog network. */
export function catalogRpcUrls(catalog: CatalogNetwork): string[] {
  return [catalog.rpcUrl];
}

/**
 * Normalise a stored entry, migrating the pre-list shape (`rpcUrl: string`) into
 * `rpcUrls: [rpcUrl]`. Everything downstream can then assume a non-empty list.
 */
export function migrateStoredNetwork(stored: StoredNetwork): StoredNetwork {
  const list = Array.isArray(stored.rpcUrls) && stored.rpcUrls.length
    ? stored.rpcUrls
    : stored.rpcUrl
      ? [stored.rpcUrl]
      : catalogRpcUrls(catalogNetworkByKey(stored.catalogKey) ?? ({ rpcUrl: '' } as CatalogNetwork));
  const rpcUrls = [...new Set(list.filter(Boolean))];
  const { rpcUrl, ...rest } = stored;
  void rpcUrl;
  return { ...rest, rpcUrls };
}

/** The shipped defaults for a stored network, or undefined when it is purely custom. */
export function networkDefaults(stored: StoredNetwork): (NetworkConfig & { rpcUrls: string[] }) | undefined {
  const catalog = catalogNetworkByKey(stored.catalogKey);
  if (!catalog) return undefined;
  return {
    id: stored.id,
    name: catalog.name,
    chainId: catalog.chainId,
    rpcUrl: catalog.rpcUrl,
    rpcUrls: catalogRpcUrls(catalog),
    symbol: catalog.symbol,
    explorer: catalog.explorer,
    logo: catalog.logo,
    catalogKey: catalog.key,
  };
}

/** The endpoint currently in use: the selected one when it is still in the list, else the first. */
export function activeRpcUrl(stored: StoredNetwork): string {
  const migrated = migrateStoredNetwork(stored);
  const selected = migrated.activeRpcUrl;
  if (selected && migrated.rpcUrls.includes(selected)) return selected;
  return migrated.rpcUrls[0] ?? '';
}

/**
 * The network as it should actually be used: catalog defaults for untouched scalar fields,
 * the user's values for edited ones, and the selected endpoint as `rpcUrl`.
 */
export function resolveNetwork(input: StoredNetwork): NetworkConfig {
  const stored = migrateStoredNetwork(input);
  const defaults = networkDefaults(stored);
  const edited = new Set(stored.edited ?? []);
  const pick = <K extends NetworkField>(field: K): StoredNetwork[K] =>
    !defaults || edited.has(field) ? stored[field] : (defaults[field] as StoredNetwork[K]);
  const explorer = pick('explorer');
  return {
    id: stored.id,
    name: pick('name') || stored.name,
    chainId: pick('chainId') || stored.chainId,
    symbol: pick('symbol') || stored.symbol,
    rpcUrl: activeRpcUrl(stored),
    rpcUrls: stored.rpcUrls,
    ...(explorer ? { explorer } : {}),
    // The logo is a bundled asset belonging to the catalog entry, not a user field.
    ...((defaults?.logo ?? stored.logo) ? { logo: defaults?.logo ?? stored.logo } : {}),
    ...(stored.catalogKey ? { catalogKey: stored.catalogKey } : {}),
  };
}

/** Whether this network still matches what the wallet shipped. */
export function isCustomised(stored: StoredNetwork): boolean {
  if (!stored.catalogKey) return false;
  return (stored.edited ?? []).length > 0 || Boolean(stored.rpcsEdited);
}

export interface NetworkEdit {
  name?: string;
  chainId?: string;
  symbol?: string;
  explorer?: string;
}

/** A validated, normalised set of network scalars. Throws with a readable message. */
export function validateNetworkEdit(input: NetworkEdit): Partial<Record<NetworkField, string>> {
  const next: Partial<Record<NetworkField, string>> = {};
  if (input.name !== undefined) {
    const name = String(input.name).trim().slice(0, 60);
    if (!name) throw new Error('Give the network a name');
    next.name = name;
  }
  if (input.chainId !== undefined) {
    const chainId = String(input.chainId).trim();
    if (!chainId) throw new Error('Give the network a chain ID');
    next.chainId = normalizeChainId(chainId); // accepts 1 or 0x1, rejects anything else
  }
  if (input.symbol !== undefined) {
    const symbol = String(input.symbol).trim().slice(0, 12);
    if (!symbol) throw new Error('Give the network a native symbol');
    next.symbol = symbol;
  }
  if (input.explorer !== undefined) {
    const explorer = String(input.explorer).trim();
    // An explorer is optional: clearing it is a legitimate edit.
    next.explorer = explorer === '' ? '' : assertRpcUrl(explorer);
  }
  return next;
}

/**
 * Apply a scalar edit. A field counts as edited only when it actually differs from the
 * shipped default, so typing the catalog value back un-marks it and that field resumes
 * tracking the catalog.
 */
export function applyNetworkEdit(input: StoredNetwork, edit: NetworkEdit): StoredNetwork {
  const stored = migrateStoredNetwork(input);
  const values = validateNetworkEdit(edit);
  const defaults = networkDefaults(stored);
  const resolved = resolveNetwork(stored);
  const edited = new Set(stored.edited ?? []);
  const next: StoredNetwork = {
    ...stored,
    name: resolved.name,
    chainId: resolved.chainId,
    symbol: resolved.symbol,
    ...(resolved.explorer ? { explorer: resolved.explorer } : {}),
  };
  if (!resolved.explorer) delete next.explorer;

  for (const field of NETWORK_FIELDS) {
    const value = values[field];
    if (value === undefined) continue;
    if (field === 'explorer' && value === '') delete next.explorer;
    else (next as unknown as Record<string, unknown>)[field] = value;
    if (!defaults) continue;
    const shipped = field === 'explorer' ? (defaults.explorer ?? '') : String(defaults[field] ?? '');
    if (value === shipped) edited.delete(field);
    else edited.add(field);
  }

  if (!defaults) {
    delete next.edited;
    return next;
  }
  const remaining = NETWORK_FIELDS.filter((field) => edited.has(field));
  if (remaining.length) next.edited = remaining;
  else delete next.edited;
  return next;
}

// --- the RPC list ---------------------------------------------------------

/** RPC entries are immutable: this adds one, it never rewrites an existing entry. */
export function addRpcUrl(input: StoredNetwork, rpcUrl: string): StoredNetwork {
  const stored = migrateStoredNetwork(input);
  const url = assertRpcUrl(String(rpcUrl ?? '').trim());
  if (stored.rpcUrls.includes(url)) throw new Error('That endpoint is already on this network');
  const next: StoredNetwork = { ...stored, rpcUrls: [...stored.rpcUrls, url] };
  return markRpcs(next);
}

/**
 * Remove an endpoint. The last one cannot go - a network with no RPC can do nothing - and
 * removing the selected one falls back to whatever remains.
 */
export function removeRpcUrl(input: StoredNetwork, rpcUrl: string): StoredNetwork {
  const stored = migrateStoredNetwork(input);
  if (!stored.rpcUrls.includes(rpcUrl)) throw new Error('That endpoint is not on this network');
  if (stored.rpcUrls.length <= 1) throw new Error('Keep at least one RPC endpoint - a network with none cannot be used. Add another first.');
  const rpcUrls = stored.rpcUrls.filter((entry) => entry !== rpcUrl);
  const next: StoredNetwork = { ...stored, rpcUrls };
  if (activeRpcUrl(stored) === rpcUrl) next.activeRpcUrl = rpcUrls[0];
  return markRpcs(next);
}

/** Choose which endpoint the network uses. Applies as soon as it is stored. */
export function selectRpcUrl(input: StoredNetwork, rpcUrl: string): StoredNetwork {
  const stored = migrateStoredNetwork(input);
  if (!stored.rpcUrls.includes(rpcUrl)) throw new Error('That endpoint is not on this network');
  return { ...stored, activeRpcUrl: rpcUrl };
}

/** Flag whether the list still matches the shipped one, so reset can be offered honestly. */
function markRpcs(stored: StoredNetwork): StoredNetwork {
  const defaults = networkDefaults(stored);
  if (!defaults) {
    const { rpcsEdited, ...rest } = stored;
    void rpcsEdited;
    return rest;
  }
  const same = stored.rpcUrls.length === defaults.rpcUrls.length
    && stored.rpcUrls.every((url, index) => url === defaults.rpcUrls[index]);
  if (same) {
    const { rpcsEdited, ...rest } = stored;
    void rpcsEdited;
    return rest;
  }
  return { ...stored, rpcsEdited: true };
}

/** Drop every override, putting the network back to what the wallet shipped. */
export function resetNetwork(input: StoredNetwork): StoredNetwork {
  const stored = migrateStoredNetwork(input);
  const defaults = networkDefaults(stored);
  if (!defaults) throw new Error('This network is not from the bundled catalog, so it has no default to reset to');
  return {
    id: stored.id,
    catalogKey: stored.catalogKey,
    name: defaults.name,
    chainId: defaults.chainId,
    symbol: defaults.symbol,
    ...(defaults.explorer ? { explorer: defaults.explorer } : {}),
    ...(defaults.logo ? { logo: defaults.logo } : {}),
    rpcUrls: [...defaults.rpcUrls],
    activeRpcUrl: defaults.rpcUrls[0],
  };
}

/** Build the stored entry for a catalog network being added for the first time. */
export function storedFromCatalog(id: string, catalog: CatalogNetwork): StoredNetwork {
  return {
    id,
    catalogKey: catalog.key,
    name: catalog.name,
    chainId: catalog.chainId,
    symbol: catalog.symbol,
    explorer: catalog.explorer,
    logo: catalog.logo,
    rpcUrls: catalogRpcUrls(catalog),
    activeRpcUrl: catalog.rpcUrl,
  };
}

/**
 * Attach catalog provenance to networks stored before overrides existed, so an entry added
 * by clicking a catalog suggestion gains a working "reset to default". Only an exact match
 * on the shipped chain ID *and* endpoint counts - a network already pointed at the user's
 * own node is genuinely custom and must stay that way.
 */
export function backfillCatalogKeys(networks: StoredNetwork[]): { networks: StoredNetwork[]; changed: boolean } {
  let changed = false;
  const next = networks.map((entry) => {
    const stored = migrateStoredNetwork(entry);
    if (stored.catalogKey) return stored;
    const match = NETWORK_CATALOG.find((catalog) =>
      catalog.chainId.toLowerCase() === String(stored.chainId).toLowerCase()
      && stored.rpcUrls.length === 1
      && stored.rpcUrls[0] === catalog.rpcUrl);
    if (!match) return stored;
    changed = true;
    return { ...stored, catalogKey: match.key };
  });
  return { networks: next, changed };
}
