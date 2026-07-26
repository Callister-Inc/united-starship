import { normalizeProviderRequest } from './provider-router';

type Listener = (...args: unknown[]) => void;

class UnitedStarShipProvider {
  readonly isMetaMask = false;
  readonly isUnitedStarShip = true;
  selectedAddress: string | null = null;
  chainId: string | null = null;
  private listeners = new Map<string, Set<Listener>>();

  constructor() {
    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window || event.data?.target !== 'USS_PAGE_EVENT') return;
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
        reject(this.error(4900, 'United Star Ship did not respond'));
      }, 120_000);
      const receive = (event: MessageEvent) => {
        if (event.source !== window || event.data?.target !== 'USS_PAGE_RESPONSE' || event.data.id !== id) return;
        window.clearTimeout(timeout);
        window.removeEventListener('message', receive);
        if (event.data.error) reject(this.error(event.data.error.code, event.data.error.message, event.data.error.data));
        else resolve(event.data.result);
      };
      window.addEventListener('message', receive);
      window.postMessage({ target: 'USS_PAGE_REQUEST', id, method: request.method, params: request.params }, '*');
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

const provider = new UnitedStarShipProvider();
const info = Object.freeze({
  uuid: '5aa95d65-0f1f-4c63-8f49-7610f1f61d21',
  name: 'United Star Ship',
  // The brand mark, redrawn as vector: the courier's flat delta hull seen from above, with
  // the amber cockpit and twin amber exhausts. Same ship as the emblem and the 3D mascot.
  icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='%23141a25'/><path d='M32 8 40 22 46 32 51 44 40 41 36 52 32 45 28 52 24 41 13 44 18 32 24 22Z' fill='%239fb0c4'/><path d='M32 8 36 15 35 44 32 45 29 44 28 15Z' fill='%23eaf2fb'/><path d='M46 32 51 44 44 42 43 34Z' fill='%23eaf2fb'/><path d='M18 32 13 44 20 42 21 34Z' fill='%23eaf2fb'/><path d='M32 15 34 20 34 25 30 25 30 20Z' fill='%23ffc400'/><rect x='24' y='40' width='5' height='4' fill='%23ffc400'/><rect x='35' y='40' width='5' height='4' fill='%23ffc400'/></svg>",
  rdns: 'inc.callister.unitedstarship',
});

const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
window.addEventListener('eip6963:requestProvider', announce);
announce();

Object.defineProperty(window, 'ussEthereum', { value: provider, configurable: false, writable: false });
if (!('ethereum' in window) || localStorage.getItem('uss:legacy-provider') === 'true') {
  Object.defineProperty(window, 'ethereum', { value: provider, configurable: true, writable: false });
}
