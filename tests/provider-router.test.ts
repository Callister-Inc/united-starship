import { describe, expect, it } from 'vitest';
import { classifyProviderMethod, normalizeProviderRequest } from '../src/provider-router';

describe('EIP-1193 request router', () => {
  it.each([
    ['eth_chainId', 'chainId'],
    ['net_version', 'netVersion'],
    ['eth_accounts', 'accounts'],
    ['eth_requestAccounts', 'requestAccounts'],
    ['wallet_requestPermissions', 'requestAccounts'],
    ['wallet_getPermissions', 'getPermissions'],
    ['wallet_revokePermissions', 'revokePermissions'],
    ['wallet_addEthereumChain', 'addChain'],
    ['wallet_switchEthereumChain', 'switchChain'],
    ['wallet_watchAsset', 'watchAsset'],
    ['eth_sendTransaction', 'sendTransaction'],
    ['personal_sign', 'personalSign'],
    ['eth_signTypedData_v4', 'signTypedDataV4'],
  ] as const)('routes %s to %s', (method, route) => {
    expect(classifyProviderMethod(method)).toBe(route);
  });

  it.each([
    'eth_getBalance',
    'eth_call',
    'eth_sendRawTransaction',
    'anvil_setBalance',
    'anvil_impersonateAccount',
    'hardhat_setStorageAt',
    'tenderly_setErc20Balance',
    'evm_mine',
    'future_unknownMethod',
  ])('routes %s to the verbatim RPC proxy', (method) => {
    expect(classifyProviderMethod(method)).toBe('rpc');
  });

  it('normalizes array and object params without modifying their values', () => {
    const arrayParams = [{ to: '0xabc', value: '0x1' }, 'latest'];
    expect(normalizeProviderRequest({ method: 'eth_call', params: arrayParams })).toEqual({ method: 'eth_call', params: arrayParams });
    const objectParams = { chainId: '0x1', rpcUrls: ['http://127.0.0.1:8545'] };
    expect(normalizeProviderRequest({ method: 'wallet_addEthereumChain', params: objectParams })).toEqual({ method: 'wallet_addEthereumChain', params: [objectParams] });
  });

  it('uses ProviderRpcError codes for malformed requests', () => {
    expect(() => normalizeProviderRequest(null)).toThrowError(expect.objectContaining({ code: -32600 }));
    expect(() => normalizeProviderRequest({ method: 'eth_call', params: 'bad' })).toThrowError(expect.objectContaining({ code: -32602 }));
  });
});
