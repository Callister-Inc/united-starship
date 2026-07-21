import type { NetworkConfig, SitePermission, TokenConfig } from './shared';
import { shortAddress } from './shared';

type UiState = {
  networks: NetworkConfig[];
  activeNetworkId: string;
  activeNetwork: NetworkConfig;
  tokens: TokenConfig[];
  permissions: SitePermission[];
  keyring: { exists: boolean; unlocked: boolean; address: `0x${string}` | null };
  nativeBalance: { raw: `0x${string}`; formatted: string } | null;
  tokenBalances: Record<string, { raw?: `0x${string}`; formatted?: string; error?: string }>;
};

const app = document.querySelector<HTMLElement>('#app')!;
let state: UiState | null = null;
let activeTab: 'wallet' | 'networks' | 'tokens' | 'sites' = 'wallet';
let feedback = '';
let feedbackError = false;

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]!);

async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await chrome.runtime.sendMessage({ target: 'BACKGROUND', type: 'UI_REQUEST', method, params }) as {
    result?: T;
    error?: { message?: string } | string;
  };
  if (response?.error) throw new Error(typeof response.error === 'string' ? response.error : response.error.message ?? 'Request failed');
  return response.result as T;
}

function setFeedback(message: string, error = false) {
  feedback = message;
  feedbackError = error;
}

async function refresh(message = '') {
  if (message) setFeedback(message);
  try {
    state = await call<UiState>('GET_STATE');
    render();
  } catch (error) {
    app.innerHTML = `<h1>UnSafe Wallet</h1><p class="error">${escapeHtml(error instanceof Error ? error.message : error)}</p><button id="retry">Retry</button>`;
    document.querySelector('#retry')?.addEventListener('click', () => void refresh());
  }
}

function lockedView(current: UiState): string {
  if (!current.keyring.exists) {
    return `
      <h1>Import a test key</h1>
      <p class="muted">Encrypted locally with AES-GCM. The decrypted key lives only in the offscreen document's memory.</p>
      <form id="import-form" class="stack card">
        <label>Raw private key<input name="privateKey" type="password" autocomplete="off" required placeholder="0x…" /></label>
        <label>Passphrase<input name="passphrase" type="password" minlength="8" required autocomplete="new-password" /></label>
        <button>Import and unlock</button>
      </form>`;
  }
  return `
    <h1>Unlock UnSafe Wallet</h1>
    <p class="address">${escapeHtml(current.keyring.address)}</p>
    <form id="unlock-form" class="stack card">
      <label>Passphrase<input name="passphrase" type="password" required autofocus autocomplete="current-password" /></label>
      <button>Unlock</button>
    </form>`;
}

function walletView(current: UiState): string {
  const balance = current.nativeBalance
    ? `${Number(current.nativeBalance.formatted).toLocaleString(undefined, { maximumFractionDigits: 6 })} ${escapeHtml(current.activeNetwork.symbol)}`
    : 'RPC unavailable';
  return `
    <div class="row between"><div><span class="pill">${escapeHtml(current.activeNetwork.name)}</span><p class="address">${escapeHtml(current.keyring.address)}</p></div><button class="small secondary" id="lock">Lock</button></div>
    <div class="balance">${balance}</div>
    <p class="muted">Read directly from <span class="address">${escapeHtml(current.activeNetwork.rpcUrl)}</span>. No hosted balance API.</p>
    <div class="card">
      <strong>Fork-first behavior</strong>
      <p class="muted">Every JSON-RPC method—including anvil_*, hardhat_*, tenderly_*, and evm_*—is sent verbatim to this endpoint.</p>
    </div>
    <button id="refresh">Refresh RPC balances</button>`;
}

function networksView(current: UiState): string {
  return `
    <h2>Configured networks</h2>
    ${current.networks.map((network) => `
      <div class="card">
        <div class="row between"><strong>${escapeHtml(network.name)}</strong><span class="pill">${escapeHtml(network.chainId)}</span></div>
        <p class="address">${escapeHtml(network.rpcUrl)}</p>
        <div class="row">
          <button class="small ${network.id === current.activeNetworkId ? 'secondary' : ''}" data-switch-network="${escapeHtml(network.id)}" ${network.id === current.activeNetworkId ? 'disabled' : ''}>${network.id === current.activeNetworkId ? 'Active' : 'Switch'}</button>
          <button class="small danger" data-remove-network="${escapeHtml(network.id)}">Remove</button>
        </div>
      </div>`).join('')}
    <h2>Add any network</h2>
    <form id="network-form" class="stack card">
      <input name="name" required placeholder="Fork name" />
      <input name="chainId" required placeholder="Chain ID, e.g. 1 or 0x1" />
      <input name="rpcUrl" type="url" required placeholder="http://127.0.0.1:8545" />
      <input name="symbol" placeholder="Native symbol (ETH)" value="ETH" />
      <button>Add network (duplicates allowed)</button>
    </form>`;
}

function tokensView(current: UiState): string {
  const tokens = current.tokens.filter((token) => token.networkId === current.activeNetworkId);
  return `
    <h2>Tokens on ${escapeHtml(current.activeNetwork.name)}</h2>
    ${tokens.length ? tokens.map((token) => {
      const balance = current.tokenBalances[token.id];
      return `<div class="card"><div class="row between"><strong>${escapeHtml(token.symbol)}</strong><button class="small danger" data-remove-token="${escapeHtml(token.id)}">Remove</button></div><p class="address">${escapeHtml(token.address)}</p><p>${balance?.formatted ? `${escapeHtml(balance.formatted)} ${escapeHtml(token.symbol)}` : `<span class="muted">${escapeHtml(balance?.error ?? 'No balance')}</span>`}</p></div>`;
    }).join('') : '<p class="muted">No watched tokens on this network.</p>'}
    <h2>Add any ERC-20</h2>
    <form id="token-form" class="stack card">
      <input name="address" required pattern="0x[0-9a-fA-F]{40}" placeholder="Token contract address" />
      <input name="symbol" placeholder="Symbol (auto-probed if blank)" />
      <input name="decimals" type="number" min="0" max="255" placeholder="Decimals (auto-probed if blank)" />
      <button>Add token — no address blocklist</button>
    </form>`;
}

function sitesView(current: UiState): string {
  return `
    <h2>Connected sites</h2>
    ${current.permissions.length ? current.permissions.map((permission) => `<div class="card"><div class="row between"><div><strong>${escapeHtml(permission.origin)}</strong><p class="address">${escapeHtml(shortAddress(permission.account))}</p></div><button class="small danger" data-revoke="${escapeHtml(permission.origin)}">Revoke</button></div></div>`).join('') : '<p class="muted">No sites are connected.</p>'}
    <p class="muted">Sites only see the active test account after an explicit connection approval.</p>`;
}

function render() {
  if (!state) return;
  if (!state.keyring.unlocked) {
    app.innerHTML = `${feedback ? `<p class="${feedbackError ? 'error' : 'success'}">${escapeHtml(feedback)}</p>` : ''}${lockedView(state)}`;
    bindLocked();
    return;
  }
  const body = activeTab === 'wallet' ? walletView(state) : activeTab === 'networks' ? networksView(state) : activeTab === 'tokens' ? tokensView(state) : sitesView(state);
  app.innerHTML = `
    <div class="row between"><div><h1>UnSafe Wallet</h1><p class="muted">Guardrail-free fork wallet</p></div><span class="pill">${escapeHtml(state.activeNetwork.chainId)}</span></div>
    <nav class="tabs">
      ${(['wallet', 'networks', 'tokens', 'sites'] as const).map((tab) => `<button data-tab="${tab}" class="${activeTab === tab ? 'active' : ''}">${tab[0]!.toUpperCase()}${tab.slice(1)}</button>`).join('')}
    </nav>
    ${feedback ? `<p class="${feedbackError ? 'error' : 'success'}">${escapeHtml(feedback)}</p>` : ''}
    ${body}`;
  bindUnlocked();
}

function bindLocked() {
  document.querySelector<HTMLFormElement>('#import-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget as HTMLFormElement);
    void call('KEYRING_IMPORT', { privateKey: values.get('privateKey'), passphrase: values.get('passphrase') })
      .then(() => refresh('Test key imported and unlocked.'))
      .catch((error: Error) => { setFeedback(error.message, true); render(); });
  });
  document.querySelector<HTMLFormElement>('#unlock-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget as HTMLFormElement);
    void call('KEYRING_UNLOCK', { passphrase: values.get('passphrase') })
      .then(() => refresh('Unlocked.'))
      .catch((error: Error) => { setFeedback(error.message, true); render(); });
  });
}

function action(selector: string, handler: (value: string) => Promise<unknown>) {
  document.querySelectorAll<HTMLElement>(selector).forEach((element) => element.addEventListener('click', () => {
    const value = Object.values(element.dataset)[0];
    if (!value) return;
    void handler(value).then(() => refresh()).catch((error: Error) => { setFeedback(error.message, true); render(); });
  }));
}

function bindUnlocked() {
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((button) => button.addEventListener('click', () => {
    activeTab = button.dataset.tab as typeof activeTab;
    feedback = '';
    render();
  }));
  document.querySelector('#lock')?.addEventListener('click', () => void call('KEYRING_LOCK').then(() => refresh('Locked.')));
  document.querySelector('#refresh')?.addEventListener('click', () => void refresh());
  action('[data-switch-network]', (id) => call('NETWORK_SWITCH', { id }));
  action('[data-remove-network]', (id) => call('NETWORK_REMOVE', { id }));
  action('[data-remove-token]', (id) => call('TOKEN_REMOVE', { id }));
  action('[data-revoke]', (origin) => call('PERMISSION_REVOKE', { origin }));
  document.querySelector<HTMLFormElement>('#network-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget as HTMLFormElement));
    void call('NETWORK_ADD', values).then(() => refresh('Network added.')).catch((error: Error) => { setFeedback(error.message, true); render(); });
  });
  document.querySelector<HTMLFormElement>('#token-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget as HTMLFormElement));
    if (!values.symbol) delete values.symbol;
    if (!values.decimals) delete values.decimals;
    void call('TOKEN_ADD', values).then(() => refresh('Token added from the active RPC.')).catch((error: Error) => { setFeedback(error.message, true); render(); });
  });
}

void refresh();
