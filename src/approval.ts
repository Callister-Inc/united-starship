import type { Hex, PendingApproval, TransactionPreview } from './shared';
import { shortAddress } from './shared';
import { describeSendOutcome, explorerTxUrl, formatFee, formatGasPrice, type SendOutcome, type SendRecord } from './send';
import { decodeCalldata, viewSignedMessage, viewTypedData, type DecodedCall, type TypedField } from './decode';

// The dapp-facing review screen. Its job is to let someone answer three questions before
// they sign: who is asking, what chain it lands on, and what the request actually does.
//
// All decoding is local (see src/decode.ts): no ABI is fetched and no signature-lookup
// service is consulted. Anything this wallet cannot decode with certainty is shown as raw
// hex and labelled undecoded - a confident-looking wrong decode would be worse than none.
//
// After Confirm, a TRANSACTION keeps this window and follows itself to an outcome (see
// `followSend`). Everything else resolves the moment it is answered and closes, as before.

const app = document.querySelector<HTMLElement>('#app')!;
const id = new URLSearchParams(location.search).get('id');
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]!);

/**
 * The request being reviewed, held here because `APPROVAL_DECIDE` deletes the pending record
 * from storage - after Confirm there is nothing left to re-fetch, and the result screen still
 * has to say who asked and which endpoint it went to.
 */
let request: PendingApproval | null = null;
let poll: ReturnType<typeof setTimeout> | null = null;

async function background<T>(type: string, payload: Record<string, unknown>): Promise<T> {
  const response = await chrome.runtime.sendMessage({ target: 'BACKGROUND', type, ...payload }) as { result?: T; error?: { message?: string } };
  if (response.error) throw new Error(response.error.message ?? 'Request failed');
  return response.result as T;
}

async function decide(approved: boolean) {
  if (!id) return;
  document.querySelectorAll('button').forEach((button) => { button.disabled = true; });
  try {
    // The send is released by this call, so for a transaction the window must be handed over
    // to the result view rather than closed - closing here is the defect, not the cleanup.
    const follows = approved && request?.kind === 'transaction' && Boolean(request.sendId);
    // Nothing is rendered until this RESOLVES. `resolveApproval` throws when its resolver has
    // gone - which is precisely what an MV3 eviction produces, and a window left open while
    // someone reads it is the ideal condition for one. Painting "Sending" first would leave
    // that error sitting under a live in-flight screen for a transaction that was never
    // released: the fourth state this screen exists to rule out.
    await background('APPROVAL_DECIDE', { id, approved });
    if (!follows) {
      window.close();
      return;
    }
    renderResult({ state: 'sending', label: 'Sending', detail: 'Handing the request to the endpoint.', live: true });
    void followSend(request!.sendId!, Date.now());
  } catch (error) {
    app.insertAdjacentHTML('afterbegin', `<p class="error">${escapeHtml(error instanceof Error ? error.message : error)}</p>`);
  }
}

// --- shared pieces --------------------------------------------------------

function kv(label: string, value: string, mono = false): string {
  return `<div class="kv"><span class="kv-k">${escapeHtml(label)}</span><span class="kv-v${mono ? ' address' : ''}">${escapeHtml(value)}</span></div>`;
}

/** Who is asking. Kept at the top of every screen and never abbreviated. */
function originHtml(pending: PendingApproval): string {
  return `
    <p class="muted req-label">Requested by</p>
    <div class="req-origin">${escapeHtml(pending.origin)}</div>`;
}

function networkHtml(pending: PendingApproval): string {
  if (!pending.network) return '';
  return `
    <h2>Signing against</h2>
    <div class="req-net">
      <div class="row"><strong>${escapeHtml(pending.network.name)}</strong><span class="spacer"></span><span class="pill mono">chain ${escapeHtml(pending.network.chainId)}</span></div>
      <div class="mono req-rpc">${escapeHtml(pending.network.rpcUrl)}</div>
    </div>`;
}

function rawHtml(title: string, payload: unknown): string {
  return `
    <details class="raw">
      <summary>${escapeHtml(title)}</summary>
      <pre>${escapeHtml(typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))}</pre>
    </details>`;
}

function warnHtml(text: string): string {
  return `<div class="send-warn">${escapeHtml(text)}</div>`;
}

// --- transaction ----------------------------------------------------------

function decodedCallHtml(call: DecodedCall): string {
  return `
    <div class="req-call">
      <div class="row"><strong>${escapeHtml(call.method)}</strong><span class="tag">${escapeHtml(call.standard)}</span><span class="spacer"></span><span class="address dim">${escapeHtml(call.selector)}</span></div>
      <div class="mono req-sig">${escapeHtml(call.signature)}</div>
      <div class="kv-list">
        ${call.params.map((param) => `
          <div class="kv">
            <span class="kv-k">${escapeHtml(param.name)}</span>
            <span class="kv-v">
              ${param.display ? `<b>${escapeHtml(param.display)}</b><br />` : ''}
              <span class="address">${escapeHtml(param.value)}</span>
              <span class="dim param-type">${escapeHtml(param.type)}</span>
            </span>
          </div>`).join('')}
      </div>
    </div>
    ${call.unlimited ? warnHtml('This grants an effectively unlimited allowance: the spender could move the whole balance, now and in future.') : ''}
    ${call.ambiguity ? `<p class="muted dim">${escapeHtml(call.ambiguity)}</p>` : ''}`;
}

function undecodedHtml(data: string): string {
  const bytes = Math.max(0, (data.length - 2) / 2);
  return `
    <div class="req-call undecoded">
      <div class="row"><strong>Undecoded call</strong><span class="spacer"></span><span class="address dim">${escapeHtml(data.slice(0, 10))}</span></div>
      <p class="muted dim">This wallet does not recognise this function signature, and it does not look one up anywhere. The raw calldata below is exactly what will be sent - ${bytes.toLocaleString()} bytes.</p>
      <pre class="calldata">${escapeHtml(data)}</pre>
    </div>`;
}

function transactionHtml(pending: PendingApproval): string {
  const preview = pending.preview;
  if (!preview) return `<h2>Review exact request</h2>${rawHtml('Raw request', pending.payload)}`;
  const value = BigInt(preview.value);
  const call = preview.data && preview.data !== '0x'
    ? decodeCalldata(preview.data, preview.asset ?? {})
    : null;
  const fee = preview.feeWei === undefined ? undefined : BigInt(preview.feeWei);
  const perGas = preview.maxFeePerGas ?? preview.gasPrice;
  const isDeploy = !preview.to;

  return `
    <h2>What this does</h2>
    <div class="kv-list req-summary">
      ${kv('From', preview.from, true)}
      ${isDeploy ? kv('To', 'a new contract (deployment)') : kv('To', preview.to!, true)}
      ${preview.asset?.symbol ? kv('Contract', `${preview.asset.name ?? preview.asset.symbol}${preview.asset.decimals === undefined ? '' : ` · ${preview.asset.decimals} decimals`}`) : ''}
      ${kv('Value', `${formatFee(value, preview.nativeSymbol)}${value === 0n ? ' (no native coin moves)' : ''}`)}
      ${preview.gas ? kv('Gas', `${BigInt(preview.gas).toLocaleString()}${perGas ? ` @ ${formatGasPrice(BigInt(perGas))}` : ''}`) : ''}
      ${fee === undefined ? '' : kv('Fee ceiling', formatFee(fee, preview.nativeSymbol))}
      ${fee === undefined || value === 0n ? '' : kv('Total debit', formatFee(value + fee, preview.nativeSymbol))}
      ${preview.nonce === undefined ? '' : kv('Nonce', String(preview.nonce))}
    </div>
    ${preview.feeError ? warnHtml(`The node would not estimate this transaction, so no fee is shown. It said: ${preview.feeError}`) : ''}
    ${preview.toIsContract === false && preview.data !== '0x' ? warnHtml('The recipient has no code on this chain, so this calldata will not run there. Check the address and the network.') : ''}
    ${preview.data && preview.data !== '0x' ? `<h2>Calldata</h2>${call ? decodedCallHtml(call) : undecodedHtml(preview.data)}` : ''}
    ${rawHtml('Raw request from the site', pending.payload)}`;
}

// --- personal_sign --------------------------------------------------------

function messageHtml(pending: PendingApproval): string {
  const data = String((pending.payload as { data?: unknown } | undefined)?.data ?? '');
  const view = viewSignedMessage(data);
  return `
    <h2>Message to sign</h2>
    ${view.encoding === 'utf-8'
      ? `<pre class="msg-text">${escapeHtml(view.text ?? '')}</pre>
         <p class="muted dim">Decoded as UTF-8 text (${view.byteLength.toLocaleString()} bytes). The bytes actually signed are below.</p>`
      : `<pre class="msg-text">${escapeHtml(view.hex)}</pre>
         <p class="muted dim">These bytes are not valid printable UTF-8, so they are shown as hex rather than dressed up as text (${view.byteLength.toLocaleString()} bytes).</p>`}
    ${view.encoding === 'utf-8' ? rawHtml('Raw bytes', view.hex) : ''}
    <p class="muted">A signature proves you control this account. Sign a message only if you understand what the site will do with it.</p>`;
}

// --- eth_signTypedData_v4 -------------------------------------------------

function typedFieldsHtml(fields: TypedField[]): string {
  return fields.map((field) => `
    <div class="kv">
      <span class="kv-k">${escapeHtml(field.path)}</span>
      <span class="kv-v"><span class="address">${escapeHtml(field.value)}</span>${field.type ? `<span class="dim param-type">${escapeHtml(field.type)}</span>` : ''}</span>
    </div>`).join('');
}

function typedDataHtml(pending: PendingApproval): string {
  const view = viewTypedData(pending.payload);
  if (!view) return `<h2>Review exact request</h2>${rawHtml('Raw typed data', pending.payload)}`;
  return `
    <h2>Typed data</h2>
    <div class="req-call">
      <div class="row"><strong>${escapeHtml(view.primaryType || 'Typed message')}</strong><span class="tag">EIP-712</span></div>
      ${view.domain.length ? `<p class="muted dim req-sub">Domain</p><div class="kv-list">${typedFieldsHtml(view.domain)}</div>` : ''}
      ${view.fields.length ? `<p class="muted dim req-sub">Message</p><div class="kv-list">${typedFieldsHtml(view.fields)}</div>` : ''}
    </div>
    ${view.truncated ? '<p class="muted dim">This structure is large; the fields above are the first part of it. The full payload is below.</p>' : ''}
    ${rawHtml('Raw typed data', pending.payload)}`;
}

// --- connect / permissions ------------------------------------------------

function connectHtml(pending: PendingApproval): string {
  const account = (pending.payload as { account?: unknown } | undefined)?.account;
  return `
    <h2>What this grants</h2>
    <ul class="grant-list">
      <li><b>See this account's address</b>${account ? ` — <span class="address">${escapeHtml(String(account))}</span>` : ''}, and its balances and activity on chain.</li>
      <li><b>Ask you to sign</b> transactions and messages. Every one of those comes back to a screen like this first - connecting does not approve anything by itself.</li>
      <li><b>Follow your active account.</b> If you switch accounts, this site sees the new one.</li>
    </ul>
    <p class="muted">It does not grant access to your Secret Recovery Phrase or private keys, and it cannot move anything on its own. You can disconnect any time from the Sites tab.</p>`;
}

function networkRequestHtml(pending: PendingApproval): string {
  const value = (pending.payload ?? {}) as Record<string, unknown>;
  const rpcUrls = Array.isArray(value.rpcUrls) ? value.rpcUrls : value.rpcUrl ? [value.rpcUrl] : [];
  const currency = value.nativeCurrency as { symbol?: unknown } | undefined;
  // `wallet_switchEthereumChain` carries only a chainId, so there is no endpoint on this
  // screen to point at - and the copy must not claim there is one.
  const proposesEndpoint = rpcUrls.length > 0;
  return `
    <h2>What this site is asking for</h2>
    <div class="kv-list">
      ${value.chainName || value.name ? kv('Network', String(value.chainName ?? value.name)) : ''}
      ${value.chainId ? kv('Chain ID', String(value.chainId), true) : ''}
      ${proposesEndpoint ? kv('RPC URL', String(rpcUrls[0]), true) : ''}
      ${currency?.symbol ? kv('Symbol', String(currency.symbol)) : ''}
    </div>
    <p class="muted">${proposesEndpoint
      ? 'This wallet keeps no network allowlist: approving adds this network and points it at exactly the endpoint above. An RPC you do not recognise can lie to you about balances and simulates nothing - check it before approving.'
      : 'This asks to switch to a chain ID you have already configured. The endpoint it will use is the one you set for that network, which you can check in the network selector - this request does not propose one.'}</p>
    ${rawHtml('Raw request from the site', pending.payload)}`;
}

function tokenRequestHtml(pending: PendingApproval): string {
  const value = (pending.payload ?? {}) as Record<string, unknown>;
  return `
    <h2>Token to watch</h2>
    <div class="kv-list">
      ${value.symbol ? kv('Symbol', String(value.symbol)) : ''}
      ${value.address ? kv('Address', String(value.address), true) : ''}
      ${value.decimals !== undefined ? kv('Decimals', String(value.decimals)) : ''}
    </div>
    <p class="muted">Adding a token only puts it on your Tokens list. It grants nothing and moves nothing; the symbol is supplied by the site, so check the contract address.</p>
    ${rawHtml('Raw request from the site', pending.payload)}`;
}

// --- after Confirm: follow the transaction to an outcome ------------------
// Before this existed, pressing Confirm closed the window and the user was told nothing at
// all - not the hash, not whether it mined, not whether it reverted. A confirmed contract
// deployment and a click that did nothing looked exactly the same, which is how someone
// deploys the same contract twice.

const POLL_MS = 1_200;
/** The hash, once seen, is kept even if the record later becomes unreadable. */
let lastHash: Hex | undefined;

const OUTCOME_TONE: Record<SendOutcome['state'], string> = {
  sending: 'pending',
  confirmed: 'ok',
  failed: 'bad',
  unknown: 'unknown',
};

function resultHashHtml(outcome: SendOutcome, explorer: string | undefined): string {
  if (!outcome.hash) {
    return '<p class="muted dim">No transaction hash yet. Nothing has reached the endpoint that this wallet can point you at.</p>';
  }
  const url = explorerTxUrl(explorer, outcome.hash);
  // Full width and stacked rather than a `kv` row: a 66-character hash squeezed into the
  // value column wraps mid-string against a wrapped label, which is the one string on this
  // screen a user may need to read character by character.
  return `
    <div class="result-hash">
      <span class="kv-k">Transaction hash</span>
      <span class="address">${escapeHtml(outcome.hash)}</span>
      <span class="row result-hash-actions">
        <button class="secondary" id="result-copy" type="button">Copy hash</button>
        ${url ? `<a class="linkish" href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">Open in the block explorer ↗</a>` : ''}
      </span>
    </div>`;
}

/**
 * One screen, four things it can say: in flight, confirmed, failed, or could-not-tell. It
 * never says nothing, and the Close button is present in every one of them - the user decides
 * when they have finished reading, not a timer.
 */
function renderResult(outcome: SendOutcome, extra: { record?: SendRecord | null; explorer?: string } = {}): void {
  const record = extra.record;
  const pending = request;
  app.innerHTML = `
    <div class="send-result ${escapeHtml(OUTCOME_TONE[outcome.state])}">
      <span class="pill">Transaction ${escapeHtml(outcome.state === 'sending' ? 'in flight' : outcome.state === 'unknown' ? 'outcome unknown' : outcome.state)}</span>
      <h1 style="margin-top:10px">${escapeHtml(outcome.label)}${outcome.live ? '<span class="result-dots" aria-hidden="true"></span>' : ''}</h1>
      <p class="result-detail">${escapeHtml(outcome.detail)}</p>
      ${outcome.error ? `<div class="send-warn">${escapeHtml(outcome.error)}</div>` : ''}
      ${resultHashHtml(outcome, extra.explorer)}
      <div class="kv-list result-facts">
        ${pending ? kv('Requested by', pending.origin) : ''}
        ${pending?.network ? kv('Network', `${pending.network.name} · chain ${pending.network.chainId}`) : ''}
        ${pending?.network ? kv('Endpoint', pending.network.rpcUrl, true) : ''}
        ${record?.blockNumber ? kv('Block', record.blockNumber.toLocaleString()) : ''}
        ${record?.gasUsed ? kv('Gas used', BigInt(record.gasUsed).toLocaleString()) : ''}
        ${record?.contractAddress ? kv('Deployed at', record.contractAddress, true) : ''}
        ${record?.creation && !record.contractAddress && record.status === 'confirmed'
    ? kv('Deployed at', 'not stated by the receipt') : ''}
      </div>
      <p class="muted">${escapeHtml(outcome.live
    ? 'This is recorded in Activity. Closing this window does not cancel anything and does not lose the record - the wallet keeps following it, and the toolbar badge counts it while it is in flight.'
    : 'This is recorded in Activity, where you can find it again.')}</p>
      <div class="approval-actions">
        ${outcome.live ? '' : '<button class="secondary" id="result-recheck" type="button">Check again</button>'}
        <button id="result-close" type="button">Close</button>
      </div>
    </div>`;
  document.querySelector('#result-close')?.addEventListener('click', () => window.close());
  document.querySelector('#result-recheck')?.addEventListener('click', () => {
    if (request?.sendId) void followSend(request.sendId, 0);
  });
  const copy = document.querySelector<HTMLButtonElement>('#result-copy');
  copy?.addEventListener('click', () => {
    if (!outcome.hash) return;
    void navigator.clipboard.writeText(outcome.hash).then(() => {
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy hash'; }, 1_200);
    }).catch(() => { copy.textContent = 'Copy failed'; });
  });
}

/**
 * Poll the worker for this one record until the answer stops being able to change.
 *
 * `confirmedAt` is when the user pressed Confirm, which is what tells a record that does not
 * exist YET (the worker is still writing it) apart from one that will never exist. A re-check
 * passes 0 so the grace window cannot mask a genuinely missing record a second time.
 */
async function followSend(sendId: string, confirmedAt: number): Promise<void> {
  if (poll !== null) { clearTimeout(poll); poll = null; }
  let response: { record: SendRecord | null; watching: boolean; watchError?: string; explorer?: string } | null = null;
  let unreachable = false;
  try {
    response = await background('APPROVAL_SEND_STATE', { sendId });
  } catch {
    // The worker did not answer. That is "could not check", never "failed": whatever was
    // broadcast is on the network regardless of whether this window can see it.
    unreachable = true;
  }
  if (response?.record?.hash) lastHash = response.record.hash;
  const outcome = describeSendOutcome(response?.record ?? null, {
    now: Date.now(),
    confirmedAt,
    watching: response?.watching ?? false,
    ...(response?.watchError ? { watchError: response.watchError } : {}),
    ...(unreachable ? { unreachable: true } : {}),
    ...(lastHash ? { lastHash } : {}),
  });
  renderResult(outcome, { record: response?.record ?? null, ...(response?.explorer ? { explorer: response.explorer } : {}) });
  if (outcome.live) poll = setTimeout(() => void followSend(sendId, confirmedAt), POLL_MS);
}

// --- render ---------------------------------------------------------------

const KIND_LABEL: Record<PendingApproval['kind'], string> = {
  connect: 'Connection request',
  transaction: 'Transaction request',
  message: 'Signature request',
  typedData: 'Typed-data signature request',
  network: 'Network request',
  token: 'Token request',
};

const CONFIRM_LABEL: Record<PendingApproval['kind'], string> = {
  connect: 'Connect',
  transaction: 'Confirm and send',
  message: 'Sign message',
  typedData: 'Sign typed data',
  network: 'Add and switch',
  token: 'Add token',
};

function bodyFor(pending: PendingApproval): string {
  switch (pending.kind) {
    case 'transaction': return transactionHtml(pending);
    case 'message': return messageHtml(pending);
    case 'typedData': return typedDataHtml(pending);
    case 'connect': return connectHtml(pending);
    case 'network': return networkRequestHtml(pending);
    case 'token': return tokenRequestHtml(pending);
  }
}

async function render() {
  if (!id) throw new Error('Missing approval id');
  const pending = await background<PendingApproval | null>('APPROVAL_GET', { id });
  if (!pending) throw new Error('This request expired. Return to the dapp and try again.');
  // Kept for the result screen: deciding deletes the pending record, so after Confirm there is
  // nothing left in storage to re-read the origin and endpoint from.
  request = pending;
  let body: string;
  try {
    body = bodyFor(pending);
  } catch (error) {
    // A payload that will not render must never leave the user staring at a blank screen
    // with a live Confirm button: fall back to the raw request.
    body = `<div class="error">This request could not be laid out: ${escapeHtml(error instanceof Error ? error.message : error)}</div>${rawHtml('Raw request from the site', pending.payload)}`;
  }
  app.innerHTML = `
    <div class="app-enter">
      <span class="pill">${escapeHtml(KIND_LABEL[pending.kind])}</span>
      <h1 style="margin-top:10px">${escapeHtml(pending.title)}</h1>
      ${originHtml(pending)}
      ${networkHtml(pending)}
      ${body}
      <p class="muted">Check the origin, the chain ID and the RPC URL above before you approve. United Starship sends this request to that endpoint exactly as written: it does not simulate, block, score, or forward it to any external service.</p>
      <div class="approval-actions"><button class="secondary" id="reject">Reject</button><button id="approve">${escapeHtml(CONFIRM_LABEL[pending.kind])}</button></div>
    </div>`;
  document.querySelector('#reject')?.addEventListener('click', () => void decide(false));
  document.querySelector('#approve')?.addEventListener('click', () => void decide(true));
}

void render().catch((error: unknown) => {
  app.innerHTML = `<h1>Approval unavailable</h1><p class="error">${escapeHtml(error instanceof Error ? error.message : error)}</p>`;
});
