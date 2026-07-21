import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NETWORK, ProviderRpcError, assertRpcUrl, normalizeChainId, rpcRequest } from '../src/shared';

afterEach(() => vi.restoreAllMocks());

describe('network normalization', () => {
  it('accepts decimal and hex chain ids without reserving mainnet', () => {
    expect(normalizeChainId(1)).toBe('0x1');
    expect(normalizeChainId('1')).toBe('0x1');
    expect(normalizeChainId('0x7a69')).toBe('0x7a69');
  });

  it('accepts localhost and arbitrary HTTP RPC URLs', () => {
    expect(assertRpcUrl('http://127.0.0.1:8545/')).toBe('http://127.0.0.1:8545');
    expect(assertRpcUrl('https://fork.example/rpc')).toBe('https://fork.example/rpc');
  });
});

describe('guardrail-free RPC proxy', () => {
  it.each(['eth_getBalance', 'anvil_setBalance', 'hardhat_impersonateAccount', 'tenderly_setBalance'])('forwards %s and params verbatim', async (method) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'ok' }), { status: 200 }));
    const params = ['0xabc', '0x123'];
    await expect(rpcRequest(DEFAULT_NETWORK, method, params)).resolves.toBe('ok');
    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String(init?.body));
    expect(body.method).toBe(method);
    expect(body.params).toEqual(params);
    expect(fetchMock.mock.calls[0]![0]).toBe(DEFAULT_NETWORK.rpcUrl);
  });

  it('preserves upstream ProviderRpcError details', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: -32001, message: 'fork said no', data: { reason: 'x' } } }), { status: 200 }));
    await expect(rpcRequest(DEFAULT_NETWORK, 'anvil_unknown')).rejects.toMatchObject({ code: -32001, message: 'fork said no', data: { reason: 'x' } } satisfies Partial<ProviderRpcError>);
  });
});
