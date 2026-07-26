import type { PendingApproval } from './shared';

const app = document.querySelector<HTMLElement>('#app')!;
const id = new URLSearchParams(location.search).get('id');
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]!);

async function background<T>(type: string, payload: Record<string, unknown>): Promise<T> {
  const response = await chrome.runtime.sendMessage({ target: 'BACKGROUND', type, ...payload }) as { result?: T; error?: { message?: string } };
  if (response.error) throw new Error(response.error.message ?? 'Request failed');
  return response.result as T;
}

async function decide(approved: boolean) {
  if (!id) return;
  document.querySelectorAll('button').forEach((button) => { button.disabled = true; });
  try {
    await background('APPROVAL_DECIDE', { id, approved });
    window.close();
  } catch (error) {
    app.insertAdjacentHTML('afterbegin', `<p class="error">${escapeHtml(error instanceof Error ? error.message : error)}</p>`);
  }
}

async function render() {
  if (!id) throw new Error('Missing approval id');
  const pending = await background<PendingApproval | null>('APPROVAL_GET', { id });
  if (!pending) throw new Error('This request expired. Return to the dapp and try again.');
  app.innerHTML = `
    <div class="app-enter">
      <span class="pill">${escapeHtml(pending.kind)}</span>
      <h1 style="margin-top:10px">${escapeHtml(pending.title)}</h1>
      <p class="muted" style="margin-bottom:6px">Requested by</p>
      <div class="req-origin">${escapeHtml(pending.origin)}</div>
      ${pending.network ? `<h2>Signing against</h2>
      <div class="req-net">
        <div class="row"><strong>${escapeHtml(pending.network.name)}</strong><span class="spacer"></span><span class="pill mono">chain ${escapeHtml(pending.network.chainId)}</span></div>
        <div class="mono req-rpc">${escapeHtml(pending.network.rpcUrl)}</div>
      </div>` : ''}
      <h2>Review exact request</h2>
      <pre>${escapeHtml(JSON.stringify(pending.payload, null, 2))}</pre>
      <p class="muted">Check the chain ID and RPC URL above before you approve. United Starship sends this request to that endpoint exactly as written: it does not simulate, block, score, or forward it to any external service.</p>
      <div class="approval-actions"><button class="secondary" id="reject">Reject</button><button id="approve">Approve</button></div>
    </div>`;
  document.querySelector('#reject')?.addEventListener('click', () => void decide(false));
  document.querySelector('#approve')?.addEventListener('click', () => void decide(true));
}

void render().catch((error: unknown) => {
  app.innerHTML = `<h1>Approval unavailable</h1><p class="error">${escapeHtml(error instanceof Error ? error.message : error)}</p>`;
});
