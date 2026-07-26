// Expanded welcome / onboarding tab, opened on first install. This is the roomy hero
// surface (where MetaMask shows its fox); the 3D mascot lazy-mounts into #mascot-canvas
// over the static-logo fallback when WebGL is available. The wallet itself is created or
// imported from the toolbar popup, which carries the full create/backup/confirm flow.
type ObState = { keyring: { exists: boolean; unlocked: boolean; accounts: { name: string; address: string }[]; address: string | null } };

const app = document.querySelector<HTMLElement>('#app')!;
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]!);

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
    <div class="hero-fallback"><img src="icons/icon-128.png" alt="United Star Ship" /></div>
  </div>`;

const headHtml = `
  <div class="ob-head">
    <div class="wm"><span>U</span>nited Star Ship</div>
    <div class="tag">A full HD wallet for local and forked-chain testing - guardrail-free, test keys only.</div>
  </div>`;

const featsHtml = `
  <div class="ob-feats">
    <div class="card"><div class="ico">🔑</div><h3>HD wallet, many accounts</h3><p>A BIP-39 Secret Recovery Phrase, add-account derivation, and import by seed or private key - encrypted on-device with AES-256-GCM.</p></div>
    <div class="card"><div class="ico">🌐</div><h3>Networks &amp; tokens</h3><p>One-click common networks and tokens with logos, plus add any custom chain, fork RPC, or ERC-20. No allowlist.</p></div>
    <div class="card"><div class="ico">🛠️</div><h3>Guardrail-free</h3><p>anvil_*, hardhat_*, tenderly_* and evm_* are forwarded verbatim to your RPC. No blocklists, no simulation, no telemetry.</p></div>
  </div>`;

function startCard(): string {
  return `
    <div class="card ob-import">
      <h2>Get started</h2>
      <p class="muted" style="margin:0 0 6px">Open <b>United Star Ship</b> from your browser toolbar, then:</p>
      <ul class="ob-steps">
        <li><b>Create a new wallet</b> - generate a 12- or 24-word Secret Recovery Phrase, back it up, and confirm.</li>
        <li><b>Import an existing wallet</b> - restore from a Secret Recovery Phrase, or import a single account by private key (the Anvil/Foundry test-key path).</li>
      </ul>
      <p class="muted dim" style="margin:12px 0 0">Your phrase and keys are encrypted locally (PBKDF2, 310k rounds) and the decrypted material lives only in an offscreen document's memory. Nothing is ever transmitted.</p>
    </div>`;
}

function doneCard(current: ObState): string {
  return `
    <div class="card">
      <div class="ob-done">
        <div class="chk">✓</div>
        <strong>Your wallet is ready</strong>
        <p class="muted">Open <b>United Star Ship</b> from your toolbar to manage accounts, switch networks, watch tokens, and connect to a dapp.</p>
        ${current.keyring.address ? `<p class="address">${escapeHtml(current.keyring.accounts[0]?.name ?? 'Account')} · ${escapeHtml(current.keyring.address)}</p>` : ''}
      </div>
    </div>`;
}

const footHtml = `<p class="ob-foot muted dim">Open source and MIT licensed. United Star Ship coexists with MetaMask via EIP-6963; it never replaces it.</p>`;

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
    app.innerHTML = `<div class="app-enter">${heroHtml}${headHtml}${featsHtml}${state.keyring.exists ? doneCard(state) : startCard()}${footHtml}</div>`;
    mountMascot();
  } catch (error) {
    app.innerHTML = `${heroHtml}${headHtml}<div class="error">${escapeHtml(error instanceof Error ? error.message : error)}</div>`;
  }
}

void render();
