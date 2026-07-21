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
  icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="%23ff4d3d"/><path d="M32 8 56 52H8L32 8Z" fill="%2317120f"/><path d="M30 22h4l-1 18h-2l-1-18Zm2 26a3 3 0 1 1 0-6 3 3 0 0 1 0 6Z" fill="white"/></svg>',
  rdns: 'io.blaicos.unsafe',
});

const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
window.addEventListener('eip6963:requestProvider', announce);
announce();

Object.defineProperty(window, 'unsafeEthereum', { value: provider, configurable: false, writable: false });
if (!('ethereum' in window) || localStorage.getItem('unsafe-wallet:legacy-provider') === 'true') {
  Object.defineProperty(window, 'ethereum', { value: provider, configurable: true, writable: false });
}
