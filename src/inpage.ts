import { normalizeProviderRequest } from './provider-router';

type Listener = (...args: unknown[]) => void;

class UnitedStarshipProvider {
  readonly isMetaMask = false;
  readonly isUnitedStarship = true;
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
        reject(this.error(4900, 'United Starship did not respond'));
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

const provider = new UnitedStarshipProvider();
// The brand mark, redrawn as vector: the courier's flat delta hull seen from above, with the
// amber cockpit and twin amber exhausts. Same ship as the emblem and the 3D mascot.
//
// EIP-6963 wants a square data-URI icon of at least 96x96, so the root carries explicit
// width/height (the viewBox keeps the artwork's own 64-unit coordinate space).
const ICON_SVG = "<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96' viewBox='0 0 64 64'>"
  + "<rect width='64' height='64' rx='14' fill='#141a25'/>"
  + "<path d='M32 8 40 22 46 32 51 44 40 41 36 52 32 45 28 52 24 41 13 44 18 32 24 22Z' fill='#9fb0c4'/>"
  + "<path d='M32 8 36 15 35 44 32 45 29 44 28 15Z' fill='#eaf2fb'/>"
  + "<path d='M46 32 51 44 44 42 43 34Z' fill='#eaf2fb'/>"
  + "<path d='M18 32 13 44 20 42 21 34Z' fill='#eaf2fb'/>"
  + "<path d='M32 15 34 20 34 25 30 25 30 20Z' fill='#ffc400'/>"
  + "<rect x='24' y='40' width='5' height='4' fill='#ffc400'/>"
  + "<rect x='35' y='40' width='5' height='4' fill='#ffc400'/></svg>";

const info = Object.freeze({
  // EIP-6963 asks for a UUIDv4 identifying this provider *session*, not a build-time
  // constant: the stable identity key is `rdns`. Generated per page so two tabs are two
  // sessions, which is what consumers expect when they de-duplicate announcements.
  uuid: crypto.randomUUID(),
  name: 'United Starship',
  // Base64 rather than raw markup: an unencoded SVG data URI carries `<`, `>`, `#`, quotes
  // and spaces, which some consumers and CSP paths mangle or reject outright.
  icon: `data:image/svg+xml;base64,${btoa(ICON_SVG)}`,
  rdns: 'inc.callister.unitedstarship',
});

const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
window.addEventListener('eip6963:requestProvider', announce);
announce();

Object.defineProperty(window, 'ussEthereum', { value: provider, configurable: false, writable: false });
if (!('ethereum' in window) || localStorage.getItem('uss:legacy-provider') === 'true') {
  Object.defineProperty(window, 'ethereum', { value: provider, configurable: true, writable: false });
}
