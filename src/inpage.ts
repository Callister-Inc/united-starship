import { normalizeProviderRequest } from './provider-router';

type Listener = (...args: unknown[]) => void;

class UnsafeEthereumProvider {
  readonly isMetaMask = false;
  readonly isUnsafeWallet = true;
  selectedAddress: string | null = null;
  chainId: string | null = null;
  private listeners = new Map<string, Set<Listener>>();

  constructor() {
    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window || event.data?.target !== 'UNSAFE_WALLET_PAGE_EVENT') return;
      const { event: name, data } = event.data as { event: string; data: unknown };
      if (name === 'chainChanged') this.chainId = String(data);
      if (name === 'accountsChanged') this.selectedAddress = Array.isArray(data) ? (data[0] ?? null) : null;
      this.emit(name, data);
    });
  }

  async request(args: { method: string; params?: unknown[] | Record<string, unknown> }): Promise<unknown> {
    const request = normalizeProviderRequest(args);
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('message', receive);
        reject(this.error(4900, 'UnSafe Wallet did not respond'));
      }, 120_000);
      const receive = (event: MessageEvent) => {
        if (event.source !== window || event.data?.target !== 'UNSAFE_WALLET_PAGE_RESPONSE' || event.data.id !== id) return;
        window.clearTimeout(timeout);
        window.removeEventListener('message', receive);
        if (event.data.error) reject(this.error(event.data.error.code, event.data.error.message, event.data.error.data));
        else resolve(event.data.result);
      };
      window.addEventListener('message', receive);
      window.postMessage({ target: 'UNSAFE_WALLET_PAGE_REQUEST', id, method: request.method, params: request.params }, '*');
    });
  }

  on(event: string, listener: Listener): this {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: unknown[]): boolean {
    const listeners = this.listeners.get(event);
    if (!listeners?.size) return false;
    for (const listener of listeners) listener(...args);
    return true;
  }

  private error(code: number, message: string, data?: unknown): Error & { code: number; data?: unknown } {
    return Object.assign(new Error(message), { code, data });
  }
}

const provider = new UnsafeEthereumProvider();
const info = Object.freeze({
  uuid: '5aa95d65-0f1f-4c63-8f49-7610f1f61d21',
  name: 'UnSafe Wallet',
  // The brain-hammer brand mark: steel brain head, brown wooden handle, hazard-amber grip.
  icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='%23141a25'/><rect x='29' y='30' width='6' height='26' rx='2' fill='%238a5a2b'/><rect x='29' y='38' width='6' height='6' fill='%23ffc400'/><path d='M14 26c0-8 8-14 18-14s18 6 18 14c0 4-3 6-7 6H21c-4 0-7-2-7-6Z' fill='%239fb0c4'/><path d='M32 12v20' stroke='%232a3342' stroke-width='2'/><path d='M22 20c3 2 3 6 0 8M42 20c-3 2-3 6 0 8' stroke='%232a3342' stroke-width='1.6' fill='none'/></svg>",
  rdns: 'io.blaicos.unsafe',
});

const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
window.addEventListener('eip6963:requestProvider', announce);
announce();

Object.defineProperty(window, 'unsafeEthereum', { value: provider, configurable: false, writable: false });
if (!('ethereum' in window) || localStorage.getItem('unsafe-wallet:legacy-provider') === 'true') {
  Object.defineProperty(window, 'ethereum', { value: provider, configurable: true, writable: false });
}
