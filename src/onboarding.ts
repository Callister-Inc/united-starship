// Expanded welcome / onboarding tab, opened on first install. This is the roomy
// hero surface (where MetaMask shows its fox); the 3D mascot lazy-mounts into
// #mascot-canvas over the static-logo fallback when WebGL is available.
type ObState = { keyring: { exists: boolean; unlocked: boolean; address: string | null } };

const app = document.querySelector<HTMLElement>('#app')!;
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]!);

let feedback = '';

async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await chrome.runtime.sendMessage({ target: 'BACKGROUND', type: 'UI_REQUEST', method, params }) as {
    result?: T; error?: { message?: string } | string;
  };
  if (response?.error) throw new Error(typeof response.error === 'string' ? response.error : response.error.message ?? 'Request failed');
  return response.result as T;
}

const heroHtml = `
  <div class="hero ob" id="hero">
    <canvas id="mascot-canvas"></canvas>
    <div class="hero-fallback"><img src="icons/icon-128.png" alt="UnSafe Wallet" /></div>
  </div>`;

const headHtml = `
  <div class="ob-head">
    <div class="wm"><span>Un</span>Safe Wallet</div>
    <div class="tag">A guardrail-free Ethereum wallet for local and forked-chain testing.</div>
  </div>`;

const featsHtml = `
  <div class="ob-feats">
    <div class="card"><div class="ico">🧩</div><h3>Any network</h3><p>Add any chain ID and RPC host, localhost or a tunnel or a fork. No network allowlist.</p></div>
    <div class="card"><div class="ico">🛠️</div><h3>Cheats passthrough</h3><p>anvil_*, hardhat_*, tenderly_* and evm_* are forwarded verbatim to your RPC.</p></div>
    <div class="card"><div class="ico">🔑</div><h3>Test keys only</h3><p>One key, encrypted on-device. No seed phrase, no recovery, no analytics.</p></div>
  </div>`;

function importCard(): string {
  return `
    ${feedback ? `<div class="error">${escapeHtml(feedback)}</div>` : ''}
    <div class="card ob-import">
      <h2>Import a test key to begin</h2>
      <form id="import-form" class="stack">
        <label>Test private key<input name="privateKey" type="password" autocomplete="off" required placeholder="0x… (an Anvil/Foundry test key)" /></label>
        <label>Passphrase <span class="dim">min 8 characters</span><input name="passphrase" type="password" minlength="8" required autocomplete="new-password" placeholder="Encrypts the key on this device" /></label>
        <button>Import and unlock</button>
      </form>
      <p class="muted dim" style="margin:12px 0 0">The key is encrypted locally with AES-256-GCM (PBKDF2, 310k rounds). The decrypted key lives only in an offscreen document's memory and is never transmitted.</p>
    </div>`;
}

function doneCard(address: string | null): string {
  return `
    <div class="card">
      <div class="ob-done">
        <div class="chk">✓</div>
        <strong>You're set up</strong>
        <p class="muted">Open <b>UnSafe Wallet</b> from your browser toolbar to manage networks, watch tokens, and connect to a dapp.</p>
        ${address ? `<p class="address">${escapeHtml(address)}</p>` : ''}
      </div>
    </div>`;
}

const footHtml = `<p class="ob-foot muted dim">Open source and MIT licensed. UnSafe Wallet coexists with MetaMask via EIP-6963; it never replaces it.</p>`;

function bind() {
  document.querySelector<HTMLFormElement>('#import-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget as HTMLFormElement);
    void call('KEYRING_IMPORT', { privateKey: values.get('privateKey'), passphrase: values.get('passphrase') })
      .then(() => { feedback = ''; void render(); })
      .catch((error: Error) => { feedback = error.message; void render(); });
  });
}

// Lazy-mount the 3D mascot over the static-logo fallback when WebGL is available.
function mountMascot() {
  const canvas = document.querySelector<HTMLCanvasElement>('#mascot-canvas');
  const hero = document.querySelector<HTMLElement>('#hero');
  if (!canvas || !hero) return;
  const gl = (() => { try { return canvas.getContext('webgl2') || canvas.getContext('webgl'); } catch { return null; } })();
  if (!gl || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; // keep the static logo
  const script = document.createElement('script');
  script.src = 'mascot.js';
  script.onerror = () => script.remove();
  document.body.appendChild(script);
}

async function render() {
  try {
    const state = await call<ObState>('GET_STATE');
    app.innerHTML = `<div class="app-enter">${heroHtml}${headHtml}${featsHtml}${state.keyring.exists ? doneCard(state.keyring.address) : importCard()}${footHtml}</div>`;
    bind();
    mountMascot();
  } catch (error) {
    app.innerHTML = `${heroHtml}${headHtml}<div class="error">${escapeHtml(error instanceof Error ? error.message : error)}</div>`;
  }
}

void render();
