import { decodeAbiParameters, encodeFunctionData, formatUnits, getAddress, type Hex } from 'viem';
import type { NetworkConfig, TokenConfig } from './shared';
import { rpcRequest } from './shared';

const erc20Abi = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const;

async function optionalCall(network: NetworkConfig, to: Hex, data: Hex): Promise<Hex | null> {
  try {
    return await rpcRequest<Hex>(network, 'eth_call', [{ to, data }, 'latest']);
  } catch {
    return null;
  }
}

export async function probeToken(network: NetworkConfig, addressInput: string): Promise<{ address: Hex; symbol?: string; name?: string; decimals?: number }> {
  const address = getAddress(addressInput) as Hex;
  const [symbolRaw, nameRaw, decimalsRaw] = await Promise.all([
    optionalCall(network, address, '0x95d89b41'),
    optionalCall(network, address, '0x06fdde03'),
    optionalCall(network, address, '0x313ce567'),
  ]);
  const result: { address: Hex; symbol?: string; name?: string; decimals?: number } = { address };
  try { if (symbolRaw) result.symbol = decodeAbiParameters([{ type: 'string' }], symbolRaw)[0]; } catch { /* non-standard token */ }
  try { if (nameRaw) result.name = decodeAbiParameters([{ type: 'string' }], nameRaw)[0]; } catch { /* non-standard token */ }
  try { if (decimalsRaw) result.decimals = Number(decodeAbiParameters([{ type: 'uint8' }], decimalsRaw)[0]); } catch { /* non-standard token */ }
  return result;
}

export async function readTokenBalance(network: NetworkConfig, token: TokenConfig, owner: Hex): Promise<{ raw: Hex; formatted: string }> {
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [owner] });
  const raw = await rpcRequest<Hex>(network, 'eth_call', [{ to: token.address, data }, 'latest']);
  const [value] = decodeAbiParameters([{ type: 'uint256' }], raw);
  return { raw: `0x${value.toString(16)}`, formatted: formatUnits(value, token.decimals) };
}
