import type { AccountMeta, NetworkConfig, SitePermission, TokenConfig } from './shared';
import { shortAddress } from './shared';
import { NETWORK_CATALOG, TOKEN_CATALOG, catalogTokensForChain, type CatalogNetwork } from './catalog';
import { AUTO_LOCK_CHOICES, type WalletSettings } from './shared';
import { assessChainClaim, defaultPayloadKind, qrMatrix, qrSvg, receivePayload, type QrPayloadKind } from './receive';
import { formatAllowance, formatExpiry, kindLabel, revokeCall, type ApprovalRow, type ApprovalScanRecord, type ApprovalTxState } from './approvals';
import { explorerTxUrl, formatFee, formatGasPrice, sendRecordLabel, type SendAssetKind, type SendQuote, type SendRecord } from './send';
import { describeScanFailure, isShortHistoryChain, type NftItem, type NftScanRecord } from './nfts';

type Hex = `0x${string}`;

type UiState = {
  networks: NetworkConfig[];
  activeNetworkId: string;
  activeNetwork: NetworkConfig;
  tokens: TokenConfig[];
  permissions: SitePermission[];
  keyring: {
    exists: boolean;
    unlocked: boolean;
    accounts: AccountMeta[];
    active: AccountMeta | null;
    activeAccountId: string | null;
    address: Hex | null;
    hasSeed: boolean;
  };
  nativeBalance: { raw: Hex; formatted: string } | null;
  tokenBalances: Record<string, { raw?: Hex; formatted?: string; error?: string }>;
  accountBalances: Record<string, { raw: Hex; formatted: string } | null>;
  /** Ids of networks that differ from the bundled defaults. */
  customisedNetworks?: string[];
};

type ApprovalsState = {
  key: string;
  owner: Hex;
  chainId: Hex;
  rpcUrl: string;
  scanning: boolean;
  busy: boolean;
  stale?: boolean;
  record: ApprovalScanRecord | null;
};

const app = document.querySelector<HTMLElement>('#app')!;
let state: UiState | null = null;

type SendState = { records: SendRecord[]; busy: boolean; explorer?: string; recordingSince?: number };

/** The send composer's own state. Held here so a re-render never loses what was typed. */
type SendForm = {
  kind: SendAssetKind;
  asset?: Hex;
  tokenId?: string;
  /** Label for a fixed (NFT) asset the composer was opened on. */
  assetLabel?: string;
  /** Held balance for an asset the token list does not carry (an NFT), in whole units. */
  heldBalance?: string;
  to: string;
  amount: string;
  step: 'form' | 'review';
  quote: SendQuote | null;
  busy: boolean;
  error: string;
};

// view routing
let view: 'main' | 'create' | 'import' | 'reveal-seed' | 'reveal-key' | 'send' | 'receive' = 'main';
let tab: 'tokens' | 'nfts' | 'activity' | 'sites' | 'approvals' = 'tokens';
let menu: 'none' | 'account' | 'network' = 'none';
let feedback = '';
let feedbackError = false;
// The value whose inline copy chip is currently showing its "copied" tick.
let copiedValue: string | null = null;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

// approvals tab (fetched separately from GET_STATE: it must poll without re-reading balances)
let approvals: ApprovalsState | null = null;
let approvalsLoading = false;
let approvalSelection = new Set<string>();
let approvalRange = 'auto';
let approvalConfirm: { ids: string[]; kind: 'revoke' } | null = null;
let approvalEdit: string | null = null; // row id whose inline "set an exact allowance" form is open
let approvalPoll: ReturnType<typeof setTimeout> | null = null;

// receive view: the chain-claim probe result and which payload the QR carries
type ReceiveContext = { address: Hex; network: NetworkConfig; forkBlock?: number };
let receive2: ReceiveContext | null = null;
let receiveKind: QrPayloadKind | null = null;

// security settings, loaded alongside the wallet state
let settings: WalletSettings | null = null;

// network editor: which row is expanded, and which networks differ from their shipped defaults
let networkEdit: string | null = null;
let networksCustomised = new Set<string>();
// explicit balance refresh
let refreshing = false;

// nfts tab (same detached-scan contract as approvals)
type NftsState = { key: string; owner: Hex; chainId: Hex; rpcUrl: string; scanning: boolean; stale?: boolean; record: NftScanRecord | null };
let nfts: NftsState | null = null;
let nftsLoading = false;
let nftRange = 'auto';
let nftPoll: ReturnType<typeof setTimeout> | null = null;
/**
 * On-chain art, fetched on demand and cached only in this popup's memory. Never written to
 * storage: a few fully-on-chain SVGs would exhaust chrome.storage.local, which has no
 * unlimitedStorage permission here. The reason is carried alongside the image so a failed
 * read is never reported as one of the other outcomes.
 */
type NftArtResult = { image?: string; reason?: 'oversize' | 'empty' | 'error' };
const nftArt = new Map<string, NftArtResult>();
let nftArtInFlight = false;

// send composer + the recent-send strip on the wallet view
let send: SendForm | null = null;
let sends: SendState | null = null;
let sendPoll: ReturnType<typeof setTimeout> | null = null;

// create-wallet flow (the seed is held only in this popup's memory until the final commit).
// mode 'create' seals a fresh vault; mode 'augment' adds a phrase to an existing wallet that
// predates the always-seed rule (created from a bare private key) through the same
// backup + confirm steps, keeping its imported accounts.
type CreateFlow = { mode: 'create' | 'augment'; step: 1 | 2 | 3; wordCount: 12 | 24; passphrase: string; mnemonic: string; saved: boolean; quiz: number[] };
let create: CreateFlow | null = null;
let reveal: { kind: 'seed' | 'key'; accountId?: string; secret?: string } | null = null;

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]!);
const fmtBalance = (value?: string) => value === undefined ? '' : Number(value).toLocaleString(undefined, { maximumFractionDigits: 6 });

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
    settings = await call<WalletSettings>('SETTINGS_GET').catch(() => settings);
    networksCustomised = new Set(state.customisedNetworks ?? []);
    render();
    // The approvals record is keyed by (chain, RPC, account), so any state change that can
    // switch those has to re-read it. Send records are filtered the same way.
    if (view === 'main' && menu === 'none' && tab === 'approvals') void loadApprovals();
    if (view === 'main' && menu === 'none' && tab === 'nfts') void loadNfts();
    if (view === 'main' && menu === 'none' && state.keyring.unlocked) void loadSends();
  } catch (error) {
    app.innerHTML = `<h1 class="center">Something went wrong</h1><div class="error">${escapeHtml(error instanceof Error ? error.message : error)}</div><button id="retry">Retry</button>`;
    document.querySelector('#retry')?.addEventListener('click', () => void refresh());
  }
}

// --- small view helpers --------------------------------------------------

let identSeq = 0;
function identicon(address: string, size = 26): string {
  const h = [...address.toLowerCase()].reduce((acc, char) => (acc * 33 + char.charCodeAt(0)) >>> 0, 5381);
  const id = `id${h.toString(36)}${identSeq++}`;
  const hue = h % 360;
  const x = (h >> 3) % size;
  const y = (h >> 9) % size;
  return `<svg class="ident" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <defs><clipPath id="${id}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></clipPath></defs>
    <g clip-path="url(#${id})">
      <rect width="${size}" height="${size}" fill="hsl(${hue} 58% 42%)"/>
      <circle cx="${x}" cy="${y}" r="${size * 0.55}" fill="hsl(${(hue + 80) % 360} 68% 55%)"/>
      <rect x="${size - x - 4}" y="${size - y}" width="${size}" height="${size * 0.5}" fill="hsl(${(hue + 200) % 360} 62% 38%)" transform="rotate(18 ${size / 2} ${size / 2})"/>
    </g>
  </svg>`;
}

function networkIcon(network: { name: string; logo?: string }, size = 22): string {
  if (network.logo) return `<img class="netlogo" style="width:${size}px;height:${size}px" src="${escapeHtml(network.logo)}" alt="" />`;
  const letter = escapeHtml((network.name || '?').trim().charAt(0).toUpperCase());
  return `<span class="netlogo glyph" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px">${letter}</span>`;
}

function tokenIcon(token: { symbol: string; logo?: string }, size = 30): string {
  if (token.logo) return `<img class="netlogo" style="width:${size}px;height:${size}px" src="${escapeHtml(token.logo)}" alt="" />`;
  const letter = escapeHtml((token.symbol || '?').trim().charAt(0).toUpperCase());
  return `<span class="netlogo glyph" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px">${letter}</span>`;
}

/**
 * The endpoint's host, for the network pill. chainId cannot identify a chain - a fork
 * happily reports 0x1 while being something else entirely - so the endpoint is the only
 * thing that tells the user which chain they are reading and signing against. That makes it
 * safety information, and it belongs in the primary sightline rather than buried.
 */
function rpcHost(rpcUrl: string): string {
  try {
    return new URL(rpcUrl).host;
  } catch {
    return rpcUrl;
  }
}

function wordmark(): string {
  return `<div class="pop-wm"><span>U</span>nited Starship</div>`;
}

/**
 * A truncated value (contract address, RPC URL) that copies itself on click. The "copied"
 * tick is local to the chip rather than the page-level feedback banner: these sit inside
 * list rows, and a banner at the top of the popup reads as unrelated to the row clicked.
 */
function copyChip(value: string, options: { display?: string; title?: string } = {}): string {
  const copied = copiedValue === value;
  const display = options.display ?? shortAddress(value);
  const title = options.title ?? 'Copy';
  return `<button class="copy-chip${copied ? ' copied' : ''}" data-copy-value="${escapeHtml(value)}" title="${escapeHtml(`${title}: ${value}`)}" aria-label="${escapeHtml(`${title}: ${value}`)}">
    <span class="address">${escapeHtml(display)}</span><span class="copy-ico">${copied ? '✓' : '⧉'}</span>
  </button>`;
}

function feedbackHtml(): string {
  return feedback ? `<div class="${feedbackError ? 'error' : 'success'}">${escapeHtml(feedback)}</div>` : '';
}

// --- welcome / lock (no wallet or locked) --------------------------------

function welcomeView(): string {
  return `
    ${wordmark()}
    <p class="muted center" style="max-width:300px;margin:2px auto 4px">A full HD wallet - seed phrase, multiple accounts, import by seed or key - with full control over every network, RPC and token.</p>
    <div class="stack" style="margin-top:14px">
      <button id="go-create">Create a new wallet</button>
      <button id="go-import" class="secondary">Import an existing wallet</button>
    </div>
    <p class="muted dim center" style="margin-top:14px">Everything is encrypted on this device with AES-256-GCM (PBKDF2, 310k rounds). No cloud, no recovery service, no analytics.</p>`;
}

function lockedView(current: UiState): string {
  const active = current.keyring.active;
  return `
    ${wordmark()}
    <h1 class="center" style="margin-top:8px">Welcome back</h1>
    ${active ? `<p class="address center">${escapeHtml(active.name)} · ${escapeHtml(shortAddress(active.address))}</p>` : ''}
    <form id="unlock-form" class="stack card">
      <label>Passphrase<input name="passphrase" type="password" required autofocus autocomplete="current-password" placeholder="Unlock your wallet" /></label>
      <button>Unlock</button>
    </form>
    <button id="reset-wallet" class="danger" style="margin-top:10px">Reset wallet</button>
    <p class="muted dim center" style="margin-top:8px">Reset erases the encrypted vault on this device. There is no passphrase recovery, and no way back in without your Secret Recovery Phrase.</p>`;
}

// --- create-wallet flow --------------------------------------------------

function createView(flow: CreateFlow): string {
  if (flow.step === 1) {
    if (flow.mode === 'augment') {
      return `
      ${wordmark()}
      <h1 class="center" style="margin-top:8px">Add a Secret Recovery Phrase</h1>
      <p class="muted center" style="max-width:320px;margin:0 auto 6px">This wallet was created from a private key alone, so it cannot derive new accounts and has no phrase to back up. Adding a phrase fixes both. Your imported accounts are kept exactly as they are.</p>
      <form id="augment-generate-form" class="stack card">
        <label>Recovery phrase length
          <select name="wordCount">
            <option value="12" ${flow.wordCount === 12 ? 'selected' : ''}>12 words (default)</option>
            <option value="24" ${flow.wordCount === 24 ? 'selected' : ''}>24 words</option>
          </select>
        </label>
        <button>Generate Secret Recovery Phrase</button>
      </form>
      <form id="augment-paste-form" class="stack card">
        <label>Or use a phrase you already have <span class="dim">12 or 24 words</span>
          <textarea name="mnemonic" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Enter your phrase, words separated by spaces"></textarea>
        </label>
        <button class="secondary">Use this phrase</button>
      </form>
      <p class="muted dim center">The phrase is validated (BIP-39 checksum) and sealed into your existing encrypted vault; your first derived account is created from it.</p>
      <button id="augment-cancel" class="secondary" style="margin-top:10px">Back</button>`;
    }
    return `
      ${wordmark()}
      <h1 class="center" style="margin-top:8px">Create a new wallet</h1>
      <form id="create-form" class="stack card">
        <label>Recovery phrase length
          <select name="wordCount">
            <option value="12" ${flow.wordCount === 12 ? 'selected' : ''}>12 words (default)</option>
            <option value="24" ${flow.wordCount === 24 ? 'selected' : ''}>24 words</option>
          </select>
        </label>
        <label>Passphrase <span class="dim">min 8 characters</span><input name="passphrase" type="password" minlength="8" required autocomplete="new-password" placeholder="Encrypts the wallet on this device" /></label>
        <label>Confirm passphrase<input name="confirm" type="password" minlength="8" required autocomplete="new-password" placeholder="Re-enter the passphrase" /></label>
        <button>Generate Secret Recovery Phrase</button>
      </form>
      <p class="muted dim center">The passphrase is never stored. Lose it and the only way back in is your Secret Recovery Phrase.</p>`;
  }
  if (flow.step === 2) {
    const words = flow.mnemonic.split(' ');
    return `
      <h1 class="center">Back up your Secret Recovery Phrase</h1>
      <p class="muted center" style="max-width:320px;margin:0 auto 6px">These ${words.length} words restore this wallet on any device. Write them down in order and keep them offline. Anyone with them controls the accounts.</p>
      <div class="seed-grid ${flow.saved ? '' : 'blurred'}" id="seed-grid">
        ${words.map((word, i) => `<div class="seed-word"><span class="n">${i + 1}</span>${escapeHtml(word)}</div>`).join('')}
      </div>
      ${flow.saved ? '' : '<button id="seed-reveal" class="secondary" style="margin-top:10px">Tap to reveal</button>'}
      <button id="seed-copy" class="secondary small" style="margin-top:10px;width:auto">Copy phrase</button>
      <label class="checkline" style="margin-top:14px"><input type="checkbox" id="seed-saved" ${flow.saved ? 'checked' : ''}/> I have saved my Secret Recovery Phrase somewhere safe.</label>
      <button id="seed-continue" ${flow.saved ? '' : 'disabled'} style="margin-top:12px">Continue</button>
      <button id="seed-back" class="secondary" style="margin-top:8px">Back</button>`;
  }
  const words = flow.mnemonic.split(' ');
  return `
    <h1 class="center">Confirm your phrase</h1>
    <p class="muted center" style="max-width:320px;margin:0 auto 8px">Fill in these words to confirm you saved the phrase.</p>
    <form id="confirm-form" class="stack card">
      ${flow.quiz.map((index) => `<label>Word #${index + 1}<input name="w${index}" autocomplete="off" autocapitalize="off" spellcheck="false" required placeholder="Word ${index + 1}" /></label>`).join('')}
      <button>${flow.mode === 'augment' ? 'Confirm and add the phrase' : 'Confirm and create wallet'}</button>
    </form>
    <button id="confirm-back" class="secondary">Back</button>
    <p class="dim muted center">Hint: words ${words.length === 24 ? '1-24' : '1-12'} in the order shown.</p>`;
}

// --- import flow ---------------------------------------------------------

function importView(current: UiState): string {
  // Adding an account to an unlocked wallet takes only a private key (no new passphrase,
  // and no seed-restore path, which would overwrite the existing vault). A fresh install
  // (no wallet yet) can restore from a seed or import a key, and sets the passphrase.
  if (current.keyring.exists) {
    return `
      ${wordmark()}
      <h1 class="center" style="margin-top:8px">Import an account</h1>
      <form id="import-key-form" class="stack card">
        <label>Private key<input name="privateKey" type="password" autocomplete="off" required placeholder="0x… private key" /></label>
        <button>Import account</button>
      </form>
      <p class="muted dim center">Adds a single standalone account to your unlocked wallet, MetaMask-style.</p>
      <button id="import-back" class="secondary" style="margin-top:10px">Back</button>`;
  }
  // First run restores by Secret Recovery Phrase ONLY. A vault sealed from a bare private
  // key can never derive accounts and has no phrase to reveal - a permanent dead end - so
  // every wallet starts from a seed, and key import is a later, additive action.
  return `
    ${wordmark()}
    <h1 class="center" style="margin-top:8px">Import an existing wallet</h1>
    <form id="import-seed-form" class="stack card">
      <label>Secret Recovery Phrase <span class="dim">12 or 24 words</span>
        <textarea name="mnemonic" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Enter your phrase, words separated by spaces"></textarea>
      </label>
      <label>Passphrase <span class="dim">min 8 characters</span><input name="passphrase" type="password" minlength="8" required autocomplete="new-password" placeholder="Encrypts the wallet on this device" /></label>
      <button>Restore wallet</button>
    </form>
    <p class="muted dim center">Restores your HD accounts. The phrase is validated (BIP-39 checksum) before anything is saved.</p>
    <p class="muted dim center">Only have a private key? Every wallet starts from a Secret Recovery Phrase - create or restore one first, then import the key as an additional account.</p>
    <button id="import-back" class="secondary" style="margin-top:10px">Back</button>`;
}

// --- reveal (seed / private key) -----------------------------------------

function revealView(current: UiState): string {
  if (!reveal) return '';
  const account = reveal.accountId ? current.keyring.accounts.find((a) => a.id === reveal!.accountId) : null;
  const title = reveal.kind === 'seed' ? 'Reveal Secret Recovery Phrase' : `Show private key`;
  if (reveal.secret) {
    const body = reveal.kind === 'seed'
      ? `<div class="seed-grid">${reveal.secret.split(' ').map((w, i) => `<div class="seed-word"><span class="n">${i + 1}</span>${escapeHtml(w)}</div>`).join('')}</div>`
      : `<div class="card"><p class="address" style="word-break:break-all">${escapeHtml(reveal.secret)}</p></div>`;
    return `
      <h1 class="center">${escapeHtml(title)}</h1>
      ${account ? `<p class="muted center">${escapeHtml(account.name)} · ${escapeHtml(shortAddress(account.address))}</p>` : ''}
      ${account?.type === 'hd' && typeof account.index === 'number' ? `<p class="address center dim">m/44'/60'/0'/0/${account.index}</p>` : ''}
      <div class="error" style="margin-top:8px">Never share this. Anyone who has it controls ${reveal.kind === 'seed' ? 'every account in this wallet' : 'this account'}.</div>
      ${body}
      <button id="reveal-copy" class="secondary small" style="width:auto;margin-top:10px">Copy</button>
      <button id="reveal-done" style="margin-top:12px">Done</button>`;
  }
  return `
    <h1 class="center">${escapeHtml(title)}</h1>
    ${account ? `<p class="muted center">${escapeHtml(account.name)} · ${escapeHtml(shortAddress(account.address))}</p>` : ''}
    ${account?.type === 'hd' && typeof account.index === 'number' ? `<p class="address center dim">m/44'/60'/0'/0/${account.index}</p>` : ''}
    <p class="muted center" style="max-width:320px;margin:0 auto 6px">Confirm your passphrase to ${reveal.kind === 'seed' ? 'reveal the recovery phrase' : 'show this account\'s private key'}.</p>
    <form id="reveal-form" class="stack card">
      <label>Passphrase<input name="passphrase" type="password" required autofocus autocomplete="current-password" placeholder="Your wallet passphrase" /></label>
      <button>Reveal</button>
    </form>
    <button id="reveal-cancel" class="secondary">Cancel</button>`;
}

// --- account switcher ----------------------------------------------------

function accountMenuView(current: UiState): string {
  const rows = current.keyring.accounts.map((account) => {
    const balance = current.accountBalances[account.id];
    const isActive = account.id === current.keyring.activeAccountId;
    return `
      <div class="acct-row ${isActive ? 'active' : ''}">
        <button class="acct-pick" data-switch-account="${escapeHtml(account.id)}"${account.type === 'hd' && typeof account.index === 'number' ? ` title="Derived at m/44'/60'/0'/0/${account.index}"` : ''}>
          ${identicon(account.address)}
          <span class="acct-meta">
            <span class="acct-name">${escapeHtml(account.name)} ${account.type === 'imported' ? '<span class="tag">Imported</span>' : ''}</span>
            <span class="address">${escapeHtml(shortAddress(account.address))}</span>
          </span>
          <span class="acct-bal">${balance ? `${fmtBalance(balance.formatted)} ${escapeHtml(current.activeNetwork.symbol)}` : '<span class="dim">—</span>'}${isActive ? '<span class="check">✓</span>' : ''}</span>
        </button>
        <div class="acct-actions">
          <button class="small secondary" data-rename-account="${escapeHtml(account.id)}">Rename</button>
          <button class="small secondary" data-show-key="${escapeHtml(account.id)}">Show private key</button>
          ${current.keyring.accounts.length > 1 ? `<button class="small danger" data-remove-account="${escapeHtml(account.id)}">Remove</button>` : ''}
        </div>
      </div>`;
  }).join('');
  return `
    <div class="menu-head"><button class="icon-btn" id="menu-close" aria-label="Back">‹</button><strong>Accounts</strong><span class="spacer"></span><button class="small secondary" id="lock">Lock</button></div>
    ${feedbackHtml()}
    <div class="acct-list">${rows}</div>
    <div class="stack" style="margin-top:12px">
      ${current.keyring.hasSeed ? '<button id="add-account">Add account</button>' : '<button id="add-seed">Add a Secret Recovery Phrase</button>'}
      <button id="import-account" class="secondary">Import account by private key</button>
      ${current.keyring.hasSeed ? '<button id="reveal-seed-btn" class="secondary">Reveal Secret Recovery Phrase</button>' : ''}
    </div>
    ${current.keyring.hasSeed ? '' : '<p class="muted dim" style="margin-top:8px">This wallet predates the phrase-first rule: it has no Secret Recovery Phrase, so it cannot derive new accounts and has nothing to back up. Add a phrase to fix both - your imported accounts are kept.</p>'}
    <h2>Security</h2>
    <div class="card">
      <label>Lock after inactivity
        <select id="auto-lock">
          ${AUTO_LOCK_CHOICES.map((choice) => {
            const value = choice.value === null ? 'never' : String(choice.value);
            const selected = (settings?.autoLockMinutes ?? null) === choice.value;
            return `<option value="${value}" ${selected ? 'selected' : ''}>${escapeHtml(choice.label)}</option>`;
          }).join('')}
        </select>
      </label>
      <p class="muted dim" style="margin:8px 0 0">Only using the wallet counts as activity - a dapp request does not hold it unlocked. Locking wipes the decrypted keys from memory; your passphrase is needed to unlock again.${settings?.autoLockMinutes === 13 ? ' The 13-minute default clears Ethereum finality (~12.8 minutes), so it will not lock while you are watching a transaction finalise.' : ''}</p>
    </div>
    <button id="lock-now" class="secondary" style="margin-top:10px">Lock now</button>`;
}

// --- network switcher ----------------------------------------------------

function networkRowHtml(network: NetworkConfig, current: UiState): string {
  const isActive = network.id === current.activeNetworkId;
  const open = networkEdit === network.id;
  const rpcUrls = network.rpcUrls ?? [network.rpcUrl];
  const customised = Boolean(network.catalogKey) && networksCustomised.has(network.id);
  return `
    <div class="net-row ${isActive ? 'active' : ''}">
      <div class="net-row-main">
        <button class="net-pick" data-switch-network="${escapeHtml(network.id)}">
          ${networkIcon(network)}
          <span class="net-meta"><span class="net-name">${escapeHtml(network.name)}</span><span class="address">chain ${escapeHtml(network.chainId)} · ${escapeHtml(network.symbol)}${customised ? ' · edited' : ''}</span></span>
          ${isActive ? '<span class="check">✓</span>' : ''}
        </button>
        <button class="small secondary" data-edit-network="${escapeHtml(network.id)}">${open ? 'Close' : 'Edit'}</button>
      </div>
      ${open ? '' : `<div class="net-rpc">${copyChip(network.rpcUrl, { display: network.rpcUrl, title: 'Copy RPC URL' })}</div>`}
      ${open ? networkEditHtml(network, rpcUrls, customised) : ''}
    </div>`;
}

/**
 * The editor. Network scalars are editable for every network, catalog ones included; RPC
 * entries are add/remove only - an endpoint is immutable, matching how MetaMask models it -
 * and one of them is selected as the network's active endpoint.
 */
function networkEditHtml(network: NetworkConfig, rpcUrls: string[], customised: boolean): string {
  return `
    <div class="net-edit">
      <p class="muted dim net-edit-head">RPC endpoints <span class="dim">select one; entries are added and removed, not edited</span></p>
      <div class="rpc-list">
        ${rpcUrls.map((url) => {
          const selected = url === network.rpcUrl;
          return `
            <div class="rpc-row ${selected ? 'selected' : ''}">
              <button class="rpc-pick" data-select-rpc="${escapeHtml(`${network.id}|${url}`)}" title="${selected ? 'In use' : 'Use this endpoint'}">
                <span class="rpc-dot" aria-hidden="true"></span>
                <span class="address">${escapeHtml(url)}</span>
              </button>
              ${rpcUrls.length > 1 ? `<button class="icon-btn danger" data-remove-rpc="${escapeHtml(`${network.id}|${url}`)}" title="Remove this endpoint" aria-label="Remove this endpoint">×</button>` : ''}
            </div>`;
        }).join('')}
      </div>
      <form class="net-rpc-form" data-rpc-form="${escapeHtml(network.id)}">
        <input name="rpcUrl" type="url" required placeholder="Add an endpoint: https://… or http://127.0.0.1:8545" />
        <button class="small secondary">Add</button>
      </form>
      <form class="net-edit-form stack" data-network-form="${escapeHtml(network.id)}">
        <label>Name<input name="name" required value="${escapeHtml(network.name)}" /></label>
        <div class="row">
          <label>Chain ID<input name="chainId" required value="${escapeHtml(network.chainId)}" /></label>
          <label>Symbol<input name="symbol" required value="${escapeHtml(network.symbol)}" /></label>
        </div>
        <label>Explorer <span class="dim">optional</span><input name="explorer" type="url" value="${escapeHtml(network.explorer ?? '')}" placeholder="https://etherscan.io" /></label>
        <div class="row">
          ${network.catalogKey ? `<button type="button" class="small secondary" data-reset-network="${escapeHtml(network.id)}" ${customised ? '' : 'disabled'}>${customised ? 'Reset to default' : 'Unchanged'}</button>` : ''}
          <button type="submit" class="small">Save network</button>
        </div>
      </form>
      ${network.catalogKey
        ? '<p class="muted dim">This is a bundled network. Anything you leave alone keeps tracking the shipped defaults; anything you change is yours and survives an update. Reset puts it all back.</p>'
        : ''}
    </div>`;
}

function networkMenuView(current: UiState): string {
  const configured = current.networks.map((network) => networkRowHtml(network, current)).join('');
  const configuredKeys = new Set(current.networks.flatMap((n) => [
    ...(n.catalogKey ? [`key:${n.catalogKey}`] : []),
    ...(n.rpcUrls ?? [n.rpcUrl]).map((url) => `${n.chainId}|${url}`),
  ]));
  const suggestions = NETWORK_CATALOG.filter((n) => !configuredKeys.has(`key:${n.key}`) && !configuredKeys.has(`${n.chainId}|${n.rpcUrl}`));
  const catalog = suggestions.map((network) => `
    <button class="net-pick catalog" data-add-network="${escapeHtml(network.key)}">
      ${networkIcon(network)}
      <span class="net-meta"><span class="net-name">${escapeHtml(network.name)}${network.testnet ? ' <span class="tag">testnet</span>' : ''}</span><span class="address">chain ${escapeHtml(network.chainId)} · ${escapeHtml(network.symbol)}</span></span>
      <span class="add">＋</span>
    </button>`).join('');
  return `
    <div class="menu-head"><button class="icon-btn" id="menu-close" aria-label="Back">‹</button><strong>Networks</strong></div>
    ${feedbackHtml()}
    <h2>Your networks</h2>
    <div class="net-list">${configured}</div>
    ${catalog ? `<h2>Common networks</h2><div class="net-list">${catalog}</div><p class="muted dim">Added networks stay editable - point one at your own node or a fork whenever you like.</p>` : ''}
    <h2>Add a network</h2>
    <form id="network-form" class="stack card">
      <input name="name" required placeholder="Name, e.g. Ethereum" />
      <input name="chainId" required placeholder="Chain ID, e.g. 1 or 0x1 (duplicates allowed)" />
      <input name="rpcUrl" type="url" required placeholder="https://rpc.example.com  or  http://127.0.0.1:8545" />
      <input name="symbol" placeholder="Native symbol" value="ETH" />
      <button>Add and switch</button>
    </form>
    <p class="muted dim">No network allowlist. Any chain ID, any HTTP(S) RPC host - local, forked or live - passed through verbatim.</p>`;
}

// --- receive ---------------------------------------------------------------

function receiveView(current: UiState): string {
  const context = receive2;
  if (!context) {
    return `<div class="menu-head"><button class="icon-btn" id="receive-close" aria-label="Back">‹</button><strong>Receive</strong></div>
      <p class="muted">Reading the network…</p>`;
  }
  const claim = assessChainClaim(context.network, context.forkBlock);
  const kind = receiveKind ?? defaultPayloadKind(claim);
  const payload = receivePayload(kind, context.address, context.network.chainId);
  const decimalChainId = BigInt(context.network.chainId).toString(10);
  // ONE rendering of the chain id everywhere on this screen. EIP-681 encodes it in decimal
  // while the wallet carries it as hex, so the two bases would otherwise sit next to each
  // other unlabelled - and on the screen where a chain mismatch loses money, a reader must
  // never have to work out that 31337 and 0x7a69 are the same number.
  const chainLabel = `${decimalChainId} (${context.network.chainId})`;

  return `
    <div class="menu-head"><button class="icon-btn" id="receive-close" aria-label="Back">‹</button><strong>Receive</strong></div>
    ${feedbackHtml()}
    <div class="card recv-card">
      <div class="recv-qr">${qrSvg(qrMatrix(payload))}</div>
      <p class="recv-kind">${kind === 'eip681'
        ? `This code carries <b>address + chain ${escapeHtml(chainLabel)}</b> (EIP-681)`
        : 'This code carries the <b>address only</b> - no chain'}</p>
      <div class="recv-toggle">
        <button class="small ${kind === 'eip681' ? '' : 'secondary'}" data-qr-kind="eip681" aria-pressed="${kind === 'eip681'}">Address + chain</button>
        <button class="small ${kind === 'address' ? '' : 'secondary'}" data-qr-kind="address" aria-pressed="${kind === 'address'}">Address only</button>
      </div>
      <p class="muted dim recv-hint">${kind === 'eip681'
        ? `Most mobile wallets read the chain from this. The URI writes it in decimal (${escapeHtml(decimalChainId)}); this wallet shows hex alongside, and they are the same chain. Switch to address-only for a scanner that understands nothing but an address.`
        : 'Any scanner can read this, but it says nothing about which chain to send on.'}</p>
    </div>

    <h2>Sending to this address on</h2>
    <div class="req-net">
      <div class="row"><strong>${escapeHtml(context.network.name)}</strong><span class="spacer"></span><span class="pill mono">chain ${escapeHtml(chainLabel)}</span></div>
      <div class="mono req-rpc">${escapeHtml(context.network.rpcUrl)}</div>
    </div>

    ${claim.diverges ? `
      <div class="send-warn recv-warn">
        <b>This endpoint is not ${escapeHtml(claim.canonicalName ?? 'that public chain')}, but it reports chain ${escapeHtml(chainLabel)}.</b>
        ${context.forkBlock !== undefined
          ? `The node says it is a fork, from block ${num(context.forkBlock)}.`
          : 'It is a local endpoint, which a public chain\'s RPC is not.'}
        A wallet scanning an EIP-681 code would read chain ${escapeHtml(chainLabel)} as ${escapeHtml(claim.canonicalName ?? 'the public chain')} and could send <b>real funds there</b> instead of here.
        The address-only code is selected for that reason - tell the sender which chain to use.
      </div>` : ''}

    <h2>Address</h2>
    <div class="card recv-addr">
      <p class="address recv-full">${escapeHtml(context.address)}</p>
      <div class="row">
        <button class="small" id="receive-copy">Copy address</button>
        ${kind === 'eip681' ? `<button class="small secondary" id="receive-copy-uri">Copy payment URI</button>` : ''}
      </div>
    </div>
    <p class="muted dim">The code is generated in the extension - no QR service is contacted, and this address is not sent anywhere.</p>`;
}

// --- send ----------------------------------------------------------------

function sendAssetValue(form: SendForm): string {
  return form.kind === 'native' ? 'native' : `${form.kind}:${form.asset}`;
}

function sendSymbol(current: UiState, form: SendForm): string {
  if (form.kind === 'native') return current.activeNetwork.symbol;
  const token = current.tokens.find((entry) => entry.networkId === current.activeNetworkId && entry.address.toLowerCase() === form.asset?.toLowerCase());
  return token?.symbol ?? form.assetLabel ?? 'asset';
}

function sendBalanceText(current: UiState, form: SendForm): string {
  if (form.kind === 'native') return current.nativeBalance ? `${fmtBalance(current.nativeBalance.formatted)} ${current.activeNetwork.symbol}` : 'unavailable';
  // An NFT is not in the watched-token list, so its held count comes from the tab that
  // opened the composer; falling through to "unknown" would be wrong, not just unhelpful.
  if (form.heldBalance !== undefined) return `${form.heldBalance} held`;
  const token = current.tokens.find((entry) => entry.networkId === current.activeNetworkId && entry.address.toLowerCase() === form.asset?.toLowerCase());
  const balance = token ? current.tokenBalances[token.id]?.formatted : undefined;
  if (balance !== undefined) return `${fmtBalance(balance)} ${token?.symbol ?? ''}`.trim();
  return form.quote ? `${fmtBalance(form.quote.spendable)} ${form.quote.symbol}` : 'reading…';
}

function kv(label: string, value: string, mono = false): string {
  return `<div class="kv"><span class="kv-k">${escapeHtml(label)}</span><span class="kv-v${mono ? ' address' : ''}">${escapeHtml(value)}</span></div>`;
}

function sendReviewHtml(form: SendForm): string {
  const quote = form.quote;
  if (!quote) return '';
  const isNft = quote.kind === 'erc721' || quote.kind === 'erc1155';
  const feeText = formatFee(BigInt(quote.feeWei), quote.nativeSymbol);
  const perGas = quote.maxFeePerGas ?? quote.gasPrice ?? '0x0';
  const total = quote.kind === 'native' ? BigInt(quote.call.value) + BigInt(quote.feeWei) : BigInt(quote.feeWei);
  return `
    <div class="card send-review">
      <strong>Confirm this transfer</strong>
      <div class="kv-list">
        ${kv('Sending', isNft ? `${quote.symbol} #${quote.tokenId}${quote.kind === 'erc1155' ? ` × ${quote.amount}` : ''}` : `${quote.amount} ${quote.symbol}`)}
        ${kv('To', quote.to, true)}
        ${quote.asset ? kv('Contract', quote.asset, true) : ''}
        ${kv('Network', `${quote.networkName} · chain ${quote.chainId}`)}
        ${kv('RPC', quote.rpcUrl, true)}
        ${kv('Gas', `${BigInt(quote.gas).toLocaleString()} @ ${formatGasPrice(BigInt(perGas))}`)}
        ${kv('Fee ceiling', feeText)}
        ${kv(quote.kind === 'native' ? 'Total debit' : 'Costs', formatFee(total, quote.nativeSymbol))}
      </div>
      <ul class="apr-calls">
        <li>
          <span class="address">${escapeHtml(quote.call.summary.replaceAll(quote.to, shortAddress(quote.to)).replaceAll(quote.from, shortAddress(quote.from)))}</span>
          <span class="address dim">to ${escapeHtml(shortAddress(quote.call.to))} · value ${escapeHtml(BigInt(quote.call.value).toString(10))} wei${quote.call.data === '0x' ? '' : ` · ${escapeHtml(quote.call.data.slice(0, 10))}…`}</span>
        </li>
      </ul>
      ${quote.warnings.map((warning) => `<div class="send-warn">${escapeHtml(warning)}</div>`).join('')}
      <p class="muted dim">Signed by this account's key in the wallet's keyring and broadcast to the RPC above. Nothing is simulated, scored, or sent anywhere else.</p>
      <div class="row">
        <button class="small secondary" id="send-back" ${form.busy ? 'disabled' : ''}>Back</button>
        <button class="small" id="send-go" ${form.busy ? 'disabled' : ''}>${form.busy ? 'Signing…' : 'Sign and send'}</button>
      </div>
    </div>`;
}

function sendView(current: UiState): string {
  if (!send) return '';
  const form = send;
  const tokens = current.tokens.filter((token) => token.networkId === current.activeNetworkId);
  const isNft = form.kind === 'erc721' || form.kind === 'erc1155';
  const symbol = sendSymbol(current, form);
  const head = `
    <div class="menu-head"><button class="icon-btn" id="send-close" aria-label="Back">‹</button><strong>Send</strong></div>
    ${form.error ? `<div class="error">${escapeHtml(form.error)}</div>` : ''}`;

  if (form.step === 'review') return `${head}${sendReviewHtml(form)}`;

  const assetField = isNft
    ? `<div class="kv-list send-fixed">${kv('Item', `${form.assetLabel ?? symbol} #${form.tokenId}`)}${kv('Contract', form.asset ?? '', true)}</div>`
    : `<label>Asset
        <select name="asset" id="send-asset">
          <option value="native" ${form.kind === 'native' ? 'selected' : ''}>${escapeHtml(current.activeNetwork.symbol)} · native coin</option>
          ${tokens.map((token) => `<option value="erc20:${escapeHtml(token.address)}" ${form.asset?.toLowerCase() === token.address.toLowerCase() ? 'selected' : ''}>${escapeHtml(token.symbol)} · ${escapeHtml(shortAddress(token.address))}</option>`).join('')}
        </select>
      </label>`;

  const amountField = form.kind === 'erc721' ? '' : `
    <label>
      <span class="row between"><span>${form.kind === 'erc1155' ? 'How many' : 'Amount'}</span><button type="button" class="linkish" id="send-max">Max</button></span>
      <input name="amount" inputmode="decimal" autocomplete="off" required value="${escapeHtml(form.amount)}" placeholder="${form.kind === 'erc1155' ? 'e.g. 1' : 'e.g. 0.25'}" />
    </label>
    <p class="muted dim send-bal">Balance: ${escapeHtml(sendBalanceText(current, form))}</p>`;

  return `
    ${head}
    <form id="send-form" class="stack card">
      ${assetField}
      <label>To<input name="to" autocomplete="off" autocapitalize="off" spellcheck="false" required value="${escapeHtml(form.to)}" placeholder="0x… recipient address" /></label>
      ${amountField}
      <button ${form.busy ? 'disabled' : ''}>${form.busy ? 'Estimating…' : 'Review'}</button>
    </form>
    <p class="muted dim">The recipient is checked for shape and EIP-55 checksum only. There is no address book, no name resolution and no scam list: verify the address and the network yourself.</p>`;
}

/** How many sends are still in flight, for the at-a-glance indicator. */
function pendingSendCount(): number {
  return (sends?.records ?? []).filter((record) => record.status === 'pending' || record.status === 'signing').length;
}

function activityRowHtml(record: SendRecord): string {
  const url = record.hash ? explorerTxUrl(sends?.explorer, record.hash) : undefined;
  // A send is recorded locally, so after an endpoint switch it may not exist on the new
  // chain. Saying so beats leaving a stale "Confirmed" standing.
  const state = record.notFound ? 'unknown' : record.status === 'confirmed' ? 'ok' : record.status === 'failed' ? 'bad' : 'pending';
  const label = record.notFound ? 'Not found on this endpoint'
    : record.status === 'confirmed' ? 'Confirmed' : record.status === 'failed' ? 'Failed' : record.status === 'signing' ? 'Signing…' : 'Pending';
  // A contract creation has no recipient at all, so it is not described as having one.
  // Where the receipt named the deployed address, that is shown; where the deployment went
  // through a FACTORY the receipt names nothing, and the row says the address was not
  // stated rather than implying there is none.
  const where = record.to
    ? `to ${escapeHtml(shortAddress(record.to))}`
    : record.contractAddress
      ? `deployed ${escapeHtml(shortAddress(record.contractAddress))}`
      : record.status === 'confirmed'
        ? 'no recipient · deployed address not stated by the receipt'
        : 'no recipient · contract creation';
  const block = record.blockNumber ? ` · block ${record.blockNumber.toLocaleString()}` : '';
  return `
    <div class="act-row ${state}">
      <span class="act-dot"></span>
      <span class="act-meta">
        <span class="act-title">${escapeHtml(`${label} · ${sendRecordLabel(record)}`)}</span>
        <span class="address">${where}${block}</span>
        ${record.origin ? `<span class="act-origin">asked for by ${escapeHtml(record.origin)}</span>` : ''}
        ${record.notFound ? '<span class="act-err">This endpoint does not know this transaction. It was sent from this wallet, but the chain now selected has no record of it.</span>' : ''}
        ${record.error && !record.notFound ? `<span class="act-err">${escapeHtml(record.error)}</span>` : ''}
      </span>
      ${record.hash ? `<span class="act-hash">${copyChip(record.hash, { title: 'Copy transaction hash' })}${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener" class="act-link" title="Open in the block explorer">↗</a>` : ''}</span>` : ''}
    </div>`;
}

/**
 * Every transaction this wallet signed from the active account on the active network, newest
 * first - transfers started here AND transactions a connected site asked for, which includes
 * contract calls and contract deployments. This is the wallet's own record, not chain
 * history: it is what was signed here, which is why it needs no indexer. A send still in
 * flight is also flagged on the tab itself, so navigating away never loses track of it.
 *
 * The empty state names its own boundary. "Nothing here" is only trustworthy if the user can
 * tell what would never have been here in the first place - a transaction sent from this
 * account by some other wallet or script cannot appear, and saying so is the difference
 * between an empty list that means "none" and one that means "we did not record it".
 */
function activityTab(current: UiState): string {
  const records = sends?.records ?? [];
  const pending = pendingSendCount();
  // The two ways this list is legitimately incomplete, both stated rather than left to be
  // discovered. Neither can be back-filled: the wallet keeps no chain index, so a transaction
  // it did not write down at the time is gone from here for good.
  const since = sends?.recordingSince;
  const sinceLine = since
    ? `This wallet started keeping this log on <b>${escapeHtml(new Date(since).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }))}</b>. Transactions it signed before then - including ones a connected site asked for - are <b>not listed and cannot be recovered</b>: this is the wallet's own log, and there is no chain index to rebuild it from. Look them up by hash in a block explorer.`
    : '';
  const scope = `<p class="muted dim">Scoped to <b>${escapeHtml(current.activeNetwork.name)}</b> and this account. It is what <i>this wallet</i> signed and broadcast - transfers you started here and transactions a connected site asked for, deployments included - and not the account's chain history: anything sent from this address by another wallet, a script or a different browser profile was never seen by this wallet and cannot appear here. ${sinceLine}</p>`;
  if (!records.length) {
    return `
      <h2>Activity</h2>
      <p class="muted">Nothing recorded for this account on ${escapeHtml(current.activeNetwork.name)}. That means nothing this wallet <i>logged</i> - not that nothing happened on chain.</p>
      ${scope}`;
  }
  return `
    <h2>Activity${pending ? ` <span class="tag known">${num(pending)} in flight</span>` : ''}</h2>
    <div class="act-list scroll">${records.map(activityRowHtml).join('')}</div>
    ${scope}`;
}

// --- unlocked wallet ---// --- unlocked wallet -----------------------------------------------------

function tokensTab(current: UiState): string {
  const watched = current.tokens.filter((token) => token.networkId === current.activeNetworkId);
  const watchedAddrs = new Set(watched.map((t) => t.address.toLowerCase()));
  const suggestions = catalogTokensForChain(current.activeNetwork.chainId).filter((t) => !watchedAddrs.has(t.address.toLowerCase()));
  const watchedHtml = watched.length ? watched.map((token) => {
    const balance = current.tokenBalances[token.id];
    return `
      <div class="asset-row">
        ${tokenIcon(token)}
        <span class="asset-meta"><span class="asset-sym">${escapeHtml(token.symbol)}</span>${copyChip(token.address, { title: 'Copy contract address' })}</span>
        <span class="asset-bal">${balance?.formatted !== undefined ? `${fmtBalance(balance.formatted)}` : `<span class="dim">${escapeHtml(balance?.error ? 'no balance' : '—')}</span>`}</span>
        <button class="small secondary" data-send-token="${escapeHtml(token.address)}">Send</button>
        <button class="icon-btn danger" data-remove-token="${escapeHtml(token.id)}" title="Remove">×</button>
      </div>`;
  }).join('') : '<p class="muted">No tokens watched on this network yet.</p>';
  // The catalog row is a div, not a button: it now carries its own copy chip, and a button
  // inside a button is invalid HTML (and swallows the inner click).
  const catalogHtml = suggestions.length ? `
    <h2>Common tokens</h2>
    <div class="asset-list">${suggestions.map((token) => `
      <div class="asset-row">
        ${tokenIcon(token)}
        <span class="asset-meta"><span class="asset-sym">${escapeHtml(token.symbol)} <span class="asset-name dim">${escapeHtml(token.name)}</span></span>${copyChip(token.address, { title: 'Copy contract address' })}</span>
        <button class="small secondary asset-add" data-add-token="${escapeHtml(token.key)}">＋ Add</button>
      </div>`).join('')}</div>` : '';
  return `
    <h2>Tokens</h2>
    <div class="asset-list">${watchedHtml}</div>
    ${catalogHtml}
    <h2>Add a custom token</h2>
    <form id="token-form" class="stack card">
      <input name="address" required pattern="0x[0-9a-fA-F]{40}" placeholder="Token contract address" />
      <div class="row">
        <input name="symbol" placeholder="Symbol (auto)" />
        <input name="decimals" type="number" min="0" max="255" placeholder="Decimals (auto)" />
      </div>
      <button>Add token</button>
    </form>
    <p class="muted dim">Metadata and balances are read from the active RPC, so any token on any chain you configure works.</p>`;
}

// --- nfts tab ------------------------------------------------------------

/**
 * A generated tile for a token with no renderable art. Deterministic from the collection
 * and token ID, so the same item always looks the same - it is a placeholder, not a claim
 * about what the art is.
 */
function nftPlaceholder(item: NftItem): string {
  const seed = [...item.id].reduce((acc, char) => (acc * 33 + char.charCodeAt(0)) >>> 0, 5381);
  const hue = seed % 360;
  return `<span class="nft-art placeholder" style="--h:${hue}" aria-hidden="true"><span>${escapeHtml(item.tokenId.length > 6 ? `${item.tokenId.slice(0, 5)}…` : `#${item.tokenId}`)}</span></span>`;
}

function nftArtHtml(item: NftItem): string {
  const art = nftArt.get(item.id)?.image;
  // Belt and braces: only ever an on-chain `data:` image reaches an <img src>. The service
  // worker already refuses anything else; this repeats the check at the point of use.
  if (art && /^data:image\//i.test(art)) {
    return `<img class="nft-art" src="${escapeHtml(art)}" alt="${escapeHtml(item.metadataName ?? `${item.collectionName ?? 'Item'} #${item.tokenId}`)}" />`;
  }
  return nftPlaceholder(item);
}

/** Why a tile shows a placeholder. Each reason is the real one, never a stand-in. */
function nftArtNote(item: NftItem): string {
  if (item.art === 'remote') return '<span class="tag">art is off chain</span>';
  if (item.art === 'none') return '<span class="tag">no art</span>';
  if (item.art === 'unreadable') return '<span class="tag">no metadata</span>';
  const reason = nftArt.get(item.id)?.reason;
  if (reason === 'oversize') return '<span class="tag">art too large</span>';
  if (reason === 'error') return '<span class="tag warn">art could not be read</span>';
  return '';
}

function nftCardHtml(item: NftItem): string {
  const title = item.metadataName ?? `${item.collectionName ?? item.collectionSymbol ?? 'Item'} #${item.tokenId}`;
  const httpLink = item.uri && /^https?:\/\//i.test(item.uri) ? item.uri : undefined;
  return `
    <div class="nft-card">
      ${nftArtHtml(item)}
      <div class="nft-body">
        <span class="nft-title">${escapeHtml(title)}</span>
        <span class="address">${escapeHtml(item.collectionName ?? shortAddress(item.collection))} · #${escapeHtml(item.tokenId)}</span>
        <span class="nft-tags">
          <span class="tag">${item.standard === 'erc1155' ? 'ERC-1155' : 'ERC-721'}</span>
          ${item.standard === 'erc1155' ? `<span class="tag">× ${escapeHtml(item.balance)}</span>` : ''}
          ${item.manual ? '<span class="tag">added</span>' : ''}
          ${nftArtNote(item)}
        </span>
        ${copyChip(item.collection, { title: 'Copy collection address' })}
        ${item.uri ? `<span class="nft-uri">${copyChip(item.uri, { display: item.uri, title: 'Copy token URI' })}${httpLink ? `<a href="${escapeHtml(httpLink)}" target="_blank" rel="noreferrer noopener" class="act-link" title="Open the metadata URI in a browser tab">↗</a>` : ''}</span>` : ''}
        <span class="nft-actions">
          <button class="small secondary" data-send-nft="${escapeHtml(item.id)}">Send</button>
          <button class="icon-btn" data-refresh-nft="${escapeHtml(item.id)}" title="Re-read ownership from chain" aria-label="Re-read ownership from chain">↻</button>
          <button class="icon-btn danger" data-remove-nft="${escapeHtml(item.id)}" title="Remove from the list" aria-label="Remove from the list">×</button>
        </span>
      </div>
    </div>`;
}

function nftsTab(current: UiState): string {
  const info = nfts;
  const record = info?.record ?? null;
  const scanning = Boolean(info?.scanning) || record?.status === 'scanning';
  const items = record?.items ?? [];
  const collections = new Set(items.map((item) => item.collection.toLowerCase())).size;

  const controls = `
    <div class="apr-controls">
      <label class="apr-range">Blocks to scan
        <select id="nft-range" ${scanning ? 'disabled' : ''}>
          ${APPROVAL_RANGES.map((option) => `<option value="${option.value}" ${nftRange === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}
        </select>
      </label>
      ${scanning
        ? '<button class="small secondary" id="nft-cancel">Cancel scan</button>'
        : `<button class="small" id="nft-scan">${record ? 'Rescan' : 'Find my NFTs'}</button>`}
    </div>`;

  if (!info) return `<h2>NFTs</h2><p class="muted">${nftsLoading ? 'Reading NFTs…' : 'NFTs are unavailable - see the message above.'}</p>`;

  const summary = record && (record.totalBlocks > 0 || items.length) ? `
    <div class="apr-summary">
      ${record.totalBlocks > 0 ? `<span class="pill mono">blocks ${num(record.fromBlock)}–${num(record.toBlock)}</span>` : ''}
      <span class="pill">${num(items.length)} item${items.length === 1 ? '' : 's'}</span>
      ${collections ? `<span class="pill">${num(collections)} collection${collections === 1 ? '' : 's'}</span>` : ''}
      ${record.forkBlock ? `<span class="pill mono">fork @ ${num(record.forkBlock)}</span>` : ''}
    </div>` : '';

  // A scan that FAILED is not an empty result. When it errors, the screen shows the failure
  // and what to do about it - never "no NFTs found", which would be the wallet asserting
  // something it did not actually establish.
  const failed = record?.status === 'error';
  const failure = failed ? describeScanFailure(record?.error) : null;
  const shortHistory = isShortHistoryChain({ latestBlock: record?.toBlock, forkBlock: record?.forkBlock });

  const statusLine = !record ? ''
    : failed && failure ? `
      <div class="error">${escapeHtml(failure.summary)}</div>
      <p class="muted dim">${escapeHtml(failure.hint)}</p>
      <details class="raw"><summary>What the RPC said</summary><pre>${escapeHtml(record.error ?? 'unknown error')}</pre></details>`
      : record.status === 'interrupted' ? `<div class="error">The scan stopped when the service worker was evicted at block ${num(record.cursor)}. Rescan to finish it.</div>`
        : record.status === 'cancelled' ? '<p class="muted dim">Scan cancelled - results below are partial.</p>'
          : '';

  // On a long-lived chain a bounded window covers hours of a history measured in years, so
  // an old holding is simply out of range however well the sweep runs. Say so plainly and
  // point at the path that does work.
  const rangeNote = record && !failed && !scanning && !shortHistory
    ? `<p class="muted dim">This is a long-running chain: the scan covered blocks ${num(record.fromBlock)}–${num(record.toBlock)}, which is a small slice of its history. Anything acquired before that window will not be found this way - add it by contract address below, or select an RPC that allows deep <span class="address">eth_getLogs</span> and widen the range.</p>`
    : '';

  const body = !record
    ? '<p class="muted">Nothing scanned yet on this network. A scan sweeps <span class="address">eth_getLogs</span> on your configured RPC for NFT transfers into this account, then re-reads <span class="address">ownerOf</span> / <span class="address">balanceOf</span> so only what you still hold is listed. That works well on a fork or a local chain; on a long-lived L1 it only covers a recent window, and the endpoint must allow historical log queries.</p>'
    : scanning
      ? scanProgressHtml(record)
      : items.length
        ? `<div class="nft-grid">${items.map(nftCardHtml).join('')}</div>`
        : failed
          ? ''
          : `<p class="muted">No NFTs found in blocks ${num(record.fromBlock)}–${num(record.toBlock)}${shortHistory ? '' : ' - a recent slice of this chain'}. ${shortHistory ? 'Widen the range, or add' : 'Add'} a collection by address below.</p>`;

  const budgetNote = [
    items.length > 60 ? 'Metadata was read for the first 60 items; the rest list by collection and token ID.' : '',
    record?.dropped ? `${num(record.dropped)} further held item${record.dropped === 1 ? '' : 's'} are not listed - one scan keeps at most 400, to stay inside the extension's storage quota.` : '',
  ].filter(Boolean).map((line) => `<p class="muted dim">${escapeHtml(line)}</p>`).join('');

  return `
    <h2>NFTs</h2>
    ${controls}
    ${summary}
    ${statusLine}
    ${info.stale && record ? `<div class="send-warn">These results were discovered against a different RPC endpoint. Balances and allowances above are re-read live, but the discovery itself is not - rescan to trust what is listed.</div>` : ''}
    ${body}
    ${rangeNote}
    ${budgetNote}
    <h2>Add by contract address${failed || (record && !shortHistory) ? ' <span class="tag known">recommended here</span>' : ''}</h2>
    <form id="nft-form" class="stack card">
      <input name="address" required pattern="0x[0-9a-fA-F]{40}" placeholder="Collection contract address" />
      <input name="tokenId" inputmode="numeric" placeholder="Token ID (required for ERC-1155)" />
      <button>Add NFT</button>
    </form>
    <p class="muted dim">Ownership is confirmed on chain before anything is added. Without a token ID this tries <span class="address">tokenOfOwnerByIndex</span>, which most collections do not implement.</p>
    <p class="muted dim">Discovery reads only your configured RPC (<span class="address">${escapeHtml(current.activeNetwork.rpcUrl)}</span>) - no NFT indexer, no metadata service. <b>Artwork is shown only when it is stored on chain</b> as a <span class="address">data:</span> URI. An image hosted off chain (http, IPFS, Arweave) is never fetched and never rewritten to a public gateway: that would leak your address and IP to a third party and needs a weaker extension CSP than this wallet ships. Those items show their metadata and a copyable URI instead.</p>`;
}

function sitesTab(current: UiState): string {
  return `
    <h2>Connected sites</h2>
    ${current.permissions.length ? current.permissions.map((permission) => `
      <div class="card"><div class="row between"><div style="min-width:0"><strong>${escapeHtml(permission.origin)}</strong><p class="address">sees ${escapeHtml(shortAddress(permission.account))}</p></div><button class="small danger" data-revoke="${escapeHtml(permission.origin)}">Revoke</button></div></div>`).join('') : '<p class="muted">No sites are connected.</p>'}
    <p class="muted">Connected sites follow your active account. Switching accounts updates what they see.</p>`;
}

// --- approvals tab -------------------------------------------------------

const APPROVAL_RANGES: { value: string; label: string }[] = [
  // Named for what it actually does: there is no fork point on a chain that is not a fork,
  // and then it is a bounded lookback, which can be short of an old approval.
  { value: 'auto', label: 'Auto (fork point, else last 5,000)' },
  { value: '5000', label: 'Last 5,000 blocks' },
  { value: '50000', label: 'Last 50,000 blocks' },
  { value: '500000', label: 'Last 500,000 blocks' },
  { value: 'all', label: 'Whole chain (from block 0)' },
];

function nftRangeParams(range: string): Record<string, unknown> {
  if (range === 'auto') return {};
  if (range === 'all') return { fromBlock: 0 };
  return { lookback: Number(range) };
}

function approvalRangeParams(): Record<string, unknown> {
  return nftRangeParams(approvalRange);
}

const num = (value: number) => value.toLocaleString();

type ScanProgressView = Pick<ApprovalScanRecord, 'phase' | 'scannedBlocks' | 'totalBlocks' | 'chunkSize' | 'candidates' | 'confirmed'>;

function scanProgressHtml(record: ScanProgressView): string {
  const blocks = record.totalBlocks > 0 ? Math.min(1, record.scannedBlocks / record.totalBlocks) : 1;
  const percent = record.phase === 'logs' ? blocks * 90
    : record.phase === 'confirm' ? 90 + (record.candidates > 0 ? (record.confirmed / record.candidates) * 8 : 8)
      : 98;
  const detail = record.phase === 'logs'
    ? `Sweeping eth_getLogs · ${num(record.scannedBlocks)} / ${num(record.totalBlocks)} blocks · chunk ${num(record.chunkSize)}`
    : record.phase === 'confirm'
      ? `Confirming on chain · ${num(record.confirmed)} / ${num(record.candidates)} candidates`
      : 'Reading token metadata…';
  return `
    <div class="apr-progress">
      <div class="apr-bar"><span style="width:${percent.toFixed(1)}%"></span></div>
      <p class="muted dim">${escapeHtml(detail)}</p>
    </div>`;
}

function approvalTxHtml(tx?: ApprovalTxState): string {
  if (!tx) return '';
  if (tx.status === 'queued') return '<span class="apr-state">Queued…</span>';
  if (tx.status === 'signing') return '<span class="apr-state">Signing…</span>';
  if (tx.status === 'pending') return `<span class="apr-state pending">Pending ${escapeHtml(tx.hash ? shortAddress(tx.hash) : '')}</span>`;
  if (tx.status === 'confirmed') return `<span class="apr-state ok">✓ ${tx.action === 'edit' ? 'Updated' : 'Revoked'} ${escapeHtml(tx.hash ? shortAddress(tx.hash) : '')}</span>`;
  return `<span class="apr-state bad">${escapeHtml(tx.error ?? 'Failed')}</span>`;
}

function approvalRowHtml(row: ApprovalRow, current: UiState, tx?: ApprovalTxState): string {
  const fungible = row.kind === 'erc20' || row.kind === 'permit2';
  const inFlight = tx?.status === 'queued' || tx?.status === 'signing' || tx?.status === 'pending';
  const value = formatAllowance(row);
  const risky = !row.revoked && (row.unlimited || row.exceedsSupply);
  const title = row.symbol || row.name || shortAddress(row.asset);
  const expires = row.kind === 'permit2' ? formatExpiry(row.expiration) : '';
  return `
    <div class="apr-row ${risky ? 'risky' : ''} ${row.revoked ? 'gone' : ''}">
      <label class="apr-pick" title="Select for batch revoke">
        <input type="checkbox" data-approval-select="${escapeHtml(row.id)}" ${approvalSelection.has(row.id) ? 'checked' : ''} ${row.revoked ? 'disabled' : ''} />
      </label>
      <div class="apr-body">
        <div class="apr-head">
          ${tokenIcon({ symbol: title, logo: row.logo }, 26)}
          <span class="apr-asset">
            <span class="apr-title">${escapeHtml(title)}<span class="tag">${escapeHtml(kindLabel(row))}</span></span>
            <span class="address">${escapeHtml(shortAddress(row.asset))}${row.name && row.symbol ? ` · ${escapeHtml(row.name)}` : ''}</span>
          </span>
          <span class="apr-value ${row.unlimited && !row.revoked ? 'unlimited' : ''}">
            ${row.revoked ? (fungible ? '0' : 'None') : escapeHtml(value)}${fungible && row.symbol && !row.unlimited && !row.revoked ? ` <span class="dim">${escapeHtml(row.symbol)}</span>` : ''}
          </span>
        </div>
        <div class="apr-spender">
          <span class="dim">to</span>
          <span class="address">${escapeHtml(shortAddress(row.spender))}</span>
          ${row.spenderLabel ? `<span class="tag known">${escapeHtml(row.spenderLabel)}</span>` : ''}
          ${row.spenderIsContract === false ? '<span class="tag warn">no code</span>' : ''}
          ${row.exceedsSupply && !row.revoked ? '<span class="tag warn">≥ supply</span>' : ''}
          ${expires ? `<span class="tag">${expires === 'no expiry' ? 'no expiry' : `expires ${escapeHtml(expires)}`}</span>` : ''}
        </div>
        <div class="apr-actions">
          ${row.revoked
            ? '<span class="apr-state ok">✓ No longer approved</span>'
            : `<button class="small danger" data-approval-revoke="${escapeHtml(row.id)}" ${inFlight ? 'disabled' : ''}>Revoke</button>
               ${fungible ? `<button class="small secondary" data-approval-edit="${escapeHtml(row.id)}" ${inFlight ? 'disabled' : ''}>Edit</button>` : ''}
               <button class="icon-btn" data-approval-refresh="${escapeHtml(row.id)}" title="Re-read this allowance from chain" aria-label="Re-read from chain" ${inFlight ? 'disabled' : ''}>↻</button>`}
          ${approvalTxHtml(tx)}
        </div>
        ${approvalEdit === row.id ? `
          <form class="apr-edit" id="approval-edit-form">
            <label>Set the allowance to <span class="dim">whole ${escapeHtml(row.symbol ?? 'tokens')}${row.decimals === undefined ? ' (raw units - decimals unknown)' : ''}</span>
              <input name="amount" inputmode="decimal" autocomplete="off" required value="${escapeHtml(row.unlimited ? '' : row.formatted ?? '')}" placeholder="e.g. 100" />
            </label>
            <div class="row">
              <button type="button" class="small secondary" id="approval-edit-cancel">Cancel</button>
              <button type="submit" class="small">Sign and set</button>
            </div>
          </form>` : ''}
        <p class="muted dim apr-meta">Granted at block ${num(row.lastBlock)} · ${escapeHtml(current.activeNetwork.name)}</p>
      </div>
    </div>`;
}

function approvalConfirmHtml(record: ApprovalScanRecord, current: UiState): string {
  if (!approvalConfirm) return '';
  const rows = approvalConfirm.ids.map((id) => record.rows.find((row) => row.id === id)).filter((row): row is ApprovalRow => Boolean(row));
  if (!rows.length) return '';
  return `
    <div class="card apr-confirm">
      <strong>Revoke ${rows.length} approval${rows.length === 1 ? '' : 's'}?</strong>
      <ul class="apr-calls">
        ${rows.map((row) => {
          const call = revokeCall(row);
          // Show the real call, with the long addresses abbreviated so it stays readable at
          // popup width; the calldata prefix is the exact selector that will be sent.
          const summary = call.summary.replaceAll(row.spender, shortAddress(row.spender)).replaceAll(row.asset, shortAddress(row.asset));
          return `<li><span class="address">${escapeHtml(summary)}</span><span class="address dim">to ${escapeHtml(shortAddress(call.to))} · ${escapeHtml(call.data.slice(0, 10))}…</span></li>`;
        }).join('')}
      </ul>
      <p class="muted dim">Signed by ${escapeHtml(current.keyring.active?.name ?? 'the active account')} and sent to ${escapeHtml(current.activeNetwork.rpcUrl)}. One transaction per approval, in order - there is no batching contract.</p>
      <div class="row">
        <button class="small secondary" id="approval-confirm-cancel">Cancel</button>
        <button class="small danger" id="approval-confirm-go">Sign and send</button>
      </div>
    </div>`;
}

function approvalsTab(current: UiState): string {
  const info = approvals;
  const record = info?.record ?? null;
  const scanning = Boolean(info?.scanning) || record?.status === 'scanning';
  const rows = record?.rows ?? [];
  const live = rows.filter((row) => !row.revoked);
  const unlimitedCount = live.filter((row) => row.unlimited).length;
  const controls = `
    <div class="apr-controls">
      <label class="apr-range">Blocks to scan
        <select id="approval-range" ${scanning ? 'disabled' : ''}>
          ${APPROVAL_RANGES.map((option) => `<option value="${option.value}" ${approvalRange === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}
        </select>
      </label>
      ${scanning
        ? '<button class="small secondary" id="approval-cancel">Cancel scan</button>'
        : `<button class="small" id="approval-scan">${record ? 'Rescan' : 'Scan approvals'}</button>`}
    </div>`;

  if (!info) return `<h2>Token approvals</h2><p class="muted">${approvalsLoading ? 'Reading approvals…' : 'Approvals are unavailable - see the message above.'}</p>`;

  const summary = record ? `
    <div class="apr-summary">
      <span class="pill mono">blocks ${num(record.fromBlock)}–${num(record.toBlock)}</span>
      <span class="pill">${num(live.length)} live</span>
      ${unlimitedCount ? `<span class="pill hazard">${num(unlimitedCount)} unlimited</span>` : ''}
      ${record.forkBlock ? `<span class="pill mono">fork @ ${num(record.forkBlock)}</span>` : ''}
    </div>` : '';

  const statusLine = !record ? ''
    : record.status === 'error' ? `
      <div class="error">${escapeHtml(describeScanFailure(record.error).summary)}</div>
      <p class="muted dim">${escapeHtml(describeScanFailure(record.error).hint.replace('add the collection by contract address below, which needs no archive access', 'or narrow the range'))}</p>
      <details class="raw"><summary>What the RPC said</summary><pre>${escapeHtml(record.error ?? 'unknown error')}</pre></details>`
      : record.status === 'interrupted' ? `<div class="error">The scan stopped when the service worker was evicted at block ${num(record.cursor)}. Rescan to finish it.</div>`
        : record.status === 'cancelled' ? '<p class="muted dim">Scan cancelled - results below are partial.</p>'
          : '';

  const body = !record
    ? `<p class="muted">Nothing scanned yet on this network. A scan sweeps <span class="address">eth_getLogs</span> on your configured RPC for approvals granted by this account, then re-reads each one on chain.</p>`
    : scanning
      ? scanProgressHtml(record)
      : rows.length
        ? `<div class="apr-list">${rows.map((row) => approvalRowHtml(row, current, record.txs.find((tx) => tx.id === row.id))).join('')}</div>`
        // A failed scan established nothing, so it must not be reported as "none found".
        : record.status === 'error'
          ? ''
          : `<p class="muted">No live approvals found in blocks ${num(record.fromBlock)}–${num(record.toBlock)}. Widen the range if you expect older ones.</p>`;

  const batch = approvalSelection.size ? `
    <div class="apr-batch">
      <span>${num(approvalSelection.size)} selected</span>
      <button class="small secondary" id="approval-selection-clear">Clear</button>
      <button class="small danger" id="approval-revoke-selected">Revoke ${num(approvalSelection.size)}</button>
    </div>` : '';

  return `
    <h2>Token approvals</h2>
    ${controls}
    ${summary}
    ${statusLine}
    ${info.stale && record ? `<div class="send-warn">These results were discovered against a different RPC endpoint. Balances and allowances above are re-read live, but the discovery itself is not - rescan to trust what is listed.</div>` : ''}
    ${record ? approvalConfirmHtml(record, current) : ''}
    ${body}
    ${batch}
    ${scanning && record ? `<p class="muted dim">Scanning runs in the background - you can close the popup and come back.</p>` : ''}
    <p class="muted dim">Discovery reads only your configured RPC (<span class="address">${escapeHtml(current.activeNetwork.rpcUrl)}</span>) - no indexer, no hosted API - and every allowance shown is re-read from chain. This is a <b>developer inspector, not a security product</b>: it checks no exploit, phishing, or scam database and makes no judgement about whether a spender is safe.</p>`;
}

function walletView(current: UiState): string {
  const active = current.keyring.active;
  const bal = current.nativeBalance;
  return `
    ${feedbackHtml()}
    <div class="wallet-bar">
      <button class="hdr-pick" id="open-accounts">
        ${active ? identicon(active.address, 22) : ''}
        <span class="hdr-meta"><span class="hdr-name">${escapeHtml(active?.name ?? 'Account')}</span><span class="address">${escapeHtml(active ? shortAddress(active.address) : '')}</span></span>
        <span class="caret">▾</span>
      </button>
      <button class="hdr-pick" id="open-networks" title="${escapeHtml(`${current.activeNetwork.name} · chain ${current.activeNetwork.chainId}\nReading from ${current.activeNetwork.rpcUrl}`)}">
        ${networkIcon(current.activeNetwork, 22)}
        <span class="hdr-meta"><span class="hdr-name">${escapeHtml(current.activeNetwork.name)}</span><span class="address hdr-rpc">${escapeHtml(rpcHost(current.activeNetwork.rpcUrl))}</span></span>
        <span class="caret">▾</span>
      </button>
    </div>
    <div class="card balance-card">
      <button class="copy-addr" id="copy-address" title="Copy address">${escapeHtml(active ? shortAddress(active.address) : '')} <span class="copy-ico">⧉</span></button>
      ${bal ? `<div class="balance">${fmtBalance(bal.formatted)}<span class="sym">${escapeHtml(current.activeNetwork.symbol)}</span></div>` : `<div class="balance rpc-down">RPC unavailable</div>`}
      <div class="balance-actions">
        <button class="small" id="open-send">Send</button>
        <button class="small secondary" id="open-receive">Receive</button>
        <button class="icon-btn${refreshing ? ' busy' : ''}" id="refresh-balances" title="Re-read balances from ${escapeHtml(current.activeNetwork.rpcUrl)}" aria-label="Refresh balances" ${refreshing ? 'disabled' : ''}>↻</button>
      </div>
      <p class="muted dim bal-src">${refreshing ? 'Reading from' : 'Balances from'} ${copyChip(current.activeNetwork.rpcUrl, { display: current.activeNetwork.rpcUrl, title: 'Copy the endpoint these numbers were read from' })}<span class="dim">chain ${escapeHtml(current.activeNetwork.chainId)}</span></p>
    </div>
    ${current.keyring.hasSeed ? '' : `
    <div class="card">
      <p class="muted" style="margin:0 0 8px">This wallet has no Secret Recovery Phrase - it cannot derive new accounts, and there is no phrase to back up or restore from.</p>
      <button class="small" id="fix-seed" style="width:auto">Add a Secret Recovery Phrase</button>
    </div>`}
    <nav class="tabs five">
      ${([['tokens', 'Tokens'], ['nfts', 'NFTs'], ['activity', 'Activity'], ['sites', 'Sites'], ['approvals', 'Approvals']] as const)
        .map(([name, label]) => {
          // A send in flight is flagged on the tab itself, so it stays discoverable from
          // any other tab once the under-balance strip is gone.
          const badge = name === 'activity' && pendingSendCount() ? '<span class="tab-dot" aria-hidden="true"></span>' : '';
          return `<button data-tab="${name}" class="${tab === name ? 'active' : ''}"${name === 'activity' && pendingSendCount() ? ` title="${num(pendingSendCount())} transaction${pendingSendCount() === 1 ? '' : 's'} in flight"` : ''}>${label}${badge}</button>`;
        }).join('')}
    </nav>
    <div class="tab-body">${
      tab === 'tokens' ? tokensTab(current)
        : tab === 'nfts' ? nftsTab(current)
          : tab === 'activity' ? activityTab(current)
            : tab === 'sites' ? sitesTab(current)
              : approvalsTab(current)}</div>`;
}

// --- render + bind -------------------------------------------------------

function viewBody(current: UiState): string {
  if (view === 'create' && create) return createView(create);
  if (view === 'import') return importView(current);
  if ((view === 'reveal-seed' || view === 'reveal-key') && reveal) return revealView(current);
  if (!current.keyring.exists) return welcomeView();
  if (!current.keyring.unlocked) return lockedView(current);
  if (view === 'send' && send) return sendView(current);
  if (view === 'receive') return receiveView(current);
  if (menu === 'account') return accountMenuView(current);
  if (menu === 'network') return networkMenuView(current);
  return walletView(current);
}

function render() {
  identSeq = 0;
  if (!state) return;
  let body: string;
  try {
    body = viewBody(state);
  } catch (error) {
    // A view that throws must not leave the previous screen frozen in place with dead
    // buttons; show it and let the user get back to the wallet.
    body = `<div class="error">This screen could not be drawn: ${escapeHtml(error instanceof Error ? error.message : error)}</div><button id="render-recover">Back to wallet</button>`;
  }
  app.innerHTML = `<div class="app-enter">${body}</div>`;
  bind();
  onClick('#render-recover', () => { view = 'main'; menu = 'none'; tab = 'tokens'; approvalConfirm = null; approvalEdit = null; send = null; receive2 = null; feedback = ''; void refresh(); });
}

function onSubmit(selector: string, handler: (values: Record<string, string>, form: HTMLFormElement) => Promise<void> | void) {
  const form = document.querySelector<HTMLFormElement>(selector);
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    void Promise.resolve(handler(values, form)).catch((error: Error) => { setFeedback(error.message, true); render(); });
  });
}

function onClick(selector: string, handler: (element: HTMLElement) => void) {
  document.querySelector<HTMLElement>(selector)?.addEventListener('click', () => handler(document.querySelector<HTMLElement>(selector)!));
}

function onData(selector: string, handler: (value: string) => Promise<unknown> | unknown) {
  document.querySelectorAll<HTMLElement>(selector).forEach((element) => element.addEventListener('click', () => {
    const value = Object.values(element.dataset)[0];
    if (value === undefined) return;
    void Promise.resolve(handler(value)).then((result) => { if (result !== false) void refresh(); }).catch((error: Error) => { setFeedback(error.message, true); render(); });
  }));
}

async function copy(text: string, message = 'Copied to clipboard.') {
  try { await navigator.clipboard.writeText(text); setFeedback(message); render(); } catch { setFeedback('Copy failed - select and copy manually.', true); render(); }
}

// Inline copy chips confirm on the chip itself and clear themselves shortly after.
async function copyValue(value: string) {
  if (copiedTimer !== null) clearTimeout(copiedTimer);
  copiedTimer = null;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    setFeedback('Copy failed - select and copy manually.', true);
    render();
    return;
  }
  copiedValue = value;
  render();
  copiedTimer = setTimeout(() => { copiedValue = null; copiedTimer = null; render(); }, 1500);
}

/** `id|rpcUrl` - the id is a UUID, so the first `|` is the separator and the URL keeps any others. */
function splitOnce(value: string): [string, string] {
  const at = value.indexOf('|');
  return at < 0 ? [value, ''] : [value.slice(0, at), value.slice(at + 1)];
}

const cssEscape = (value: string) => value.replace(/["\\]/g, '\\$&');

function bindCopyChips() {
  document.querySelectorAll<HTMLElement>('[data-copy-value]').forEach((element) => element.addEventListener('click', () => {
    void copyValue(element.dataset.copyValue ?? '');
  }));
}

function pickQuiz(count: number): number[] {
  const indices = new Set<number>();
  while (indices.size < 3) indices.add(Math.floor(Math.random() * count));
  return [...indices].sort((a, b) => a - b);
}

function bind() {
  if (!state) return;

  // welcome
  onClick('#go-create', () => { create = { mode: 'create', step: 1, wordCount: 12, passphrase: '', mnemonic: '', saved: false, quiz: [] }; view = 'create'; feedback = ''; render(); });
  onClick('#go-import', () => { view = 'import'; feedback = ''; render(); });

  // locked
  onSubmit('#unlock-form', async (values) => { await call('KEYRING_UNLOCK', { passphrase: values.passphrase }); await refresh('Unlocked.'); });
  onClick('#reset-wallet', () => {
    if (!confirm('Reset the wallet? This erases the encrypted vault and all accounts on this device. There is no recovery without your Secret Recovery Phrase.')) return;
    void call('WALLET_RESET').then(() => refresh('Wallet reset. Create or import a wallet to begin.')).catch((error: Error) => { setFeedback(error.message, true); render(); });
  });

  bindCopyChips();
  bindReceive();
  bindSend();
  bindCreate();
  bindImport();
  bindReveal();
  bindAccountMenu();
  bindNetworkMenu();
  bindWallet();
}

/** Enter the add-a-phrase flow for a wallet that predates the always-seed rule. */
function startAddSeed() {
  create = { mode: 'augment', step: 1, wordCount: 12, passphrase: '', mnemonic: '', saved: false, quiz: [] };
  view = 'create';
  menu = 'none';
  feedback = '';
  render();
}

function bindCreate() {
  if (view !== 'create' || !create) return;
  const flow = create;
  onSubmit('#create-form', async (values) => {
    const passphrase = values.passphrase ?? '';
    if (passphrase !== values.confirm) throw new Error('The passphrases do not match');
    if (passphrase.length < 8) throw new Error('Use a passphrase of at least 8 characters');
    flow.wordCount = values.wordCount === '24' ? 24 : 12;
    flow.passphrase = passphrase;
    const { mnemonic } = await call<{ mnemonic: string }>('WALLET_GENERATE_MNEMONIC', { wordCount: flow.wordCount });
    flow.mnemonic = mnemonic;
    flow.step = 2;
    feedback = '';
    render();
  });
  // augment: same generate -> back up -> confirm steps, committing into the existing vault.
  onSubmit('#augment-generate-form', async (values) => {
    flow.wordCount = values.wordCount === '24' ? 24 : 12;
    const { mnemonic } = await call<{ mnemonic: string }>('WALLET_GENERATE_MNEMONIC', { wordCount: flow.wordCount });
    flow.mnemonic = mnemonic;
    flow.step = 2;
    feedback = '';
    render();
  });
  // A phrase the user already holds is already backed up; no backup quiz for it.
  onSubmit('#augment-paste-form', async (values) => {
    await call('WALLET_ADD_SEED', { mnemonic: values.mnemonic });
    create = null;
    view = 'main';
    await refresh('Secret Recovery Phrase added. Your first derived account is ready.');
  });
  onClick('#augment-cancel', () => { create = null; view = 'main'; menu = 'none'; feedback = ''; render(); });
  onClick('#seed-reveal', () => { flow.saved = true; render(); }); // reveal unblurs; the checkbox still gates Continue
  onClick('#seed-grid', () => { if (!flow.saved) { flow.saved = true; render(); } });
  onClick('#seed-copy', () => void copy(flow.mnemonic, 'Recovery phrase copied.'));
  const savedBox = document.querySelector<HTMLInputElement>('#seed-saved');
  savedBox?.addEventListener('change', () => { flow.saved = savedBox.checked; render(); });
  onClick('#seed-continue', () => { flow.quiz = pickQuiz(flow.mnemonic.split(' ').length); flow.step = 3; render(); });
  onClick('#seed-back', () => { flow.step = 1; render(); });
  onSubmit('#confirm-form', async (values) => {
    const words = flow.mnemonic.split(' ');
    const wrong = flow.quiz.some((index) => (values[`w${index}`] ?? '').trim().toLowerCase() !== words[index]);
    if (wrong) throw new Error('Those words do not match. Check your backup and try again.');
    if (flow.mode === 'augment') {
      await call('WALLET_ADD_SEED', { mnemonic: flow.mnemonic });
    } else {
      await call('WALLET_CREATE', { mnemonic: flow.mnemonic, passphrase: flow.passphrase });
    }
    const done = flow.mode === 'augment' ? 'Secret Recovery Phrase added. Your first derived account is ready.' : 'Wallet created. Your first account is ready.';
    create = null;
    view = 'main';
    await refresh(done);
  });
  onClick('#confirm-back', () => { flow.step = 2; render(); });
}

function bindImport() {
  if (view !== 'import') return;
  onSubmit('#import-seed-form', async (values) => { await call('WALLET_IMPORT_SEED', { mnemonic: values.mnemonic, passphrase: values.passphrase }); view = 'main'; await refresh('Wallet restored from your Secret Recovery Phrase.'); });
  onSubmit('#import-key-form', async (values) => { await call('WALLET_IMPORT_KEY', { privateKey: values.privateKey }); view = 'main'; await refresh('Account imported.'); });
  onClick('#import-back', () => { view = 'main'; feedback = ''; render(); });
}

function bindReveal() {
  if ((view !== 'reveal-seed' && view !== 'reveal-key') || !reveal) return;
  const current = reveal;
  onSubmit('#reveal-form', async (values) => {
    if (current.kind === 'seed') {
      const { mnemonic } = await call<{ mnemonic: string }>('REVEAL_SEED', { passphrase: values.passphrase });
      current.secret = mnemonic;
    } else {
      const { privateKey } = await call<{ privateKey: string }>('REVEAL_PRIVATE_KEY', { id: current.accountId, passphrase: values.passphrase });
      current.secret = privateKey;
    }
    feedback = '';
    render();
  });
  onClick('#reveal-copy', () => current.secret && void copy(current.secret, 'Copied. Handle with care.'));
  onClick('#reveal-done', () => { reveal = null; view = 'main'; menu = 'none'; feedback = ''; void refresh(); });
  onClick('#reveal-cancel', () => { reveal = null; view = 'main'; feedback = ''; render(); });
}

function bindAccountMenu() {
  if (menu !== 'account') return;
  onClick('#menu-close', () => { menu = 'none'; feedback = ''; render(); });
  onClick('#lock', () => void call('KEYRING_LOCK').then(() => { menu = 'none'; return refresh('Locked.'); }));
  onClick('#lock-now', () => void call('KEYRING_LOCK').then(() => { menu = 'none'; return refresh('Locked. The decrypted keys have been wiped from memory.'); }));
  const autoLock = document.querySelector<HTMLSelectElement>('#auto-lock');
  autoLock?.addEventListener('change', () => void (async () => {
    settings = await call<WalletSettings>('SETTINGS_SET', { autoLockMinutes: autoLock.value === 'never' ? null : Number(autoLock.value) });
    setFeedback(settings.autoLockMinutes === null
      ? 'Auto-lock off. The wallet stays unlocked until you lock it or the browser closes.'
      : `The wallet will lock after ${settings.autoLockMinutes} minute${settings.autoLockMinutes === 1 ? '' : 's'} of inactivity.`);
    render();
  })());
  onData('[data-switch-account]', (id) => call('ACCOUNT_SWITCH', { id }).then(() => { menu = 'none'; }));
  onData('[data-remove-account]', (id) => {
    if (!confirm('Remove this account from the wallet?')) return false;
    return call('ACCOUNT_REMOVE', { id });
  });
  onData('[data-show-key]', (id) => { reveal = { kind: 'key', accountId: id }; view = 'reveal-key'; feedback = ''; render(); return false; });
  onData('[data-rename-account]', (id) => {
    const account = state!.keyring.accounts.find((a) => a.id === id);
    const name = prompt('Account name', account?.name ?? '');
    if (name === null) return false;
    return call('ACCOUNT_RENAME', { id, name });
  });
  onClick('#add-account', () => void call<{ address: string; index?: number }>('ACCOUNT_ADD')
    .then(({ index }) => refresh(typeof index === 'number' ? `Derived a new account at m/44'/60'/0'/0/${index}.` : 'Derived a new account.'))
    .catch((error: Error) => { setFeedback(error.message, true); render(); }));
  onClick('#add-seed', startAddSeed);
  onClick('#import-account', () => { view = 'import'; menu = 'none'; feedback = ''; render(); });
  onClick('#reveal-seed-btn', () => { reveal = { kind: 'seed' }; view = 'reveal-seed'; feedback = ''; render(); });
}

function bindNetworkMenu() {
  if (menu !== 'network') return;
  onClick('#menu-close', () => { menu = 'none'; networkEdit = null; feedback = ''; render(); });
  onData('[data-switch-network]', (id) => call('NETWORK_SWITCH', { id }).then(() => { menu = 'none'; networkEdit = null; }));
  onData('[data-remove-network]', (id) => call('NETWORK_REMOVE', { id }));
  onData('[data-add-network]', async (key) => {
    const network = NETWORK_CATALOG.find((n) => n.key === key) as CatalogNetwork;
    // catalogKey keeps its provenance, so the added network stays resettable to the
    // shipped defaults however much it is later edited.
    const added = await call<{ id: string }>('NETWORK_ADD', { catalogKey: network.key, name: network.name, chainId: network.chainId, rpcUrl: network.rpcUrl, symbol: network.symbol, explorer: network.explorer, logo: network.logo });
    await call('NETWORK_SWITCH', { id: added.id });
    menu = 'none';
  });

  // --- the per-network editor ---
  onData('[data-edit-network]', (id) => { networkEdit = networkEdit === id ? null : id; feedback = ''; render(); return false; });
  onData('[data-reset-network]', async (id) => {
    await call('NETWORK_RESET', { id });
    void refreshBalances('Network reset to the bundled defaults.');
    return false;
  });
  // An RPC entry is immutable: it is selected, added or removed, never rewritten.
  onData('[data-select-rpc]', async (value) => {
    const [id, rpcUrl] = splitOnce(value);
    await call('NETWORK_RPC_SELECT', { id, rpcUrl });
    // Close back to the wallet, the way switching networks does: "applies immediately" is
    // only true if you can see the balance it applied to.
    menu = 'none';
    networkEdit = null;
    void refreshBalances(`Now reading from ${rpcUrl}.`);
    return false;
  });
  onData('[data-remove-rpc]', async (value) => {
    const [id, rpcUrl] = splitOnce(value);
    await call('NETWORK_RPC_REMOVE', { id, rpcUrl });
    void refreshBalances('Endpoint removed.');
    return false;
  });
  document.querySelectorAll<HTMLFormElement>('[data-rpc-form]').forEach((form) => onSubmit(`[data-rpc-form="${cssEscape(form.dataset.rpcForm ?? '')}"]`, async (values) => {
    await call('NETWORK_RPC_ADD', { id: form.dataset.rpcForm, rpcUrl: values.rpcUrl });
    await refresh('Endpoint added. Select it to start reading from it.');
  }));
  document.querySelectorAll<HTMLFormElement>('[data-network-form]').forEach((form) => onSubmit(`[data-network-form="${cssEscape(form.dataset.networkForm ?? '')}"]`, async (values) => {
    await call('NETWORK_UPDATE', { id: form.dataset.networkForm, name: values.name, chainId: values.chainId, symbol: values.symbol, explorer: values.explorer });
    await refreshBalances('Network saved.');
  }));
  onSubmit('#network-form', async (values) => { const network = await call<{ id: string }>('NETWORK_ADD', values); await call('NETWORK_SWITCH', { id: network.id }); menu = 'none'; await refresh('Network added and selected.'); });
}

/**
 * Re-read native and token balances from the endpoint currently selected. Nothing is cached
 * on either side - GET_STATE issues fresh `eth_getBalance` / `balanceOf` calls against the
 * active network every time - so this is simply a re-read, shown as one while it runs.
 */
type ChainRefresh = { tokens: number; nfts: number; approvals: number; txs: number; txsNotFound: number; scansStale: boolean };

/**
 * Re-read the CHEAP chain-scoped set from the endpoint currently selected: native and token
 * balances, ownership of NFTs already listed, allowances already discovered, and receipts for
 * transactions already recorded. It deliberately does NOT start a discovery sweep - those are
 * expensive `eth_getLogs` walks and stay on their own Rescan button.
 */
async function refreshBalances(prefix?: string): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  render();
  let summary: ChainRefresh | null = null;
  try {
    summary = await call<ChainRefresh>('CHAIN_REFRESH').catch(() => null);
    // A changed number after an endpoint switch must be explainable, not mysterious: say
    // which endpoint is now being read and what was re-read from it.
    await refresh(prefix ? `${prefix} ${refreshSummary(summary)}` : refreshSummary(summary));
  } finally {
    refreshing = false;
    render();
    if (tab === 'approvals') void loadApprovals();
    if (tab === 'nfts') void loadNfts();
    void loadSends();
  }
}

/** Say what was actually re-read, rather than a generic "refreshed". */
function refreshSummary(summary: ChainRefresh | null): string {
  if (!summary) return 'Balances re-read from the active RPC.';
  const parts = ['balances'];
  if (summary.tokens) parts.push(`${num(summary.tokens)} token balance${summary.tokens === 1 ? '' : 's'}`);
  if (summary.nfts) parts.push(`${num(summary.nfts)} NFT${summary.nfts === 1 ? '' : 's'}`);
  if (summary.approvals) parts.push(`${num(summary.approvals)} approval${summary.approvals === 1 ? '' : 's'}`);
  if (summary.txs) parts.push(`${num(summary.txs)} transaction${summary.txs === 1 ? '' : 's'}`);
  const tail = summary.txsNotFound
    ? ` ${num(summary.txsNotFound)} transaction${summary.txsNotFound === 1 ? ' is' : 's are'} unknown to this endpoint.`
    : '';
  return `Re-read ${parts.join(', ')} from the active RPC.${tail}`;
}

async function openReceive(): Promise<void> {
  view = 'receive';
  receive2 = null;
  receiveKind = null;
  feedback = '';
  render();
  try {
    receive2 = await call<ReceiveContext>('RECEIVE_CONTEXT');
  } catch (error) {
    setFeedback(error instanceof Error ? error.message : String(error), true);
  }
  render();
}

function bindReceive() {
  if (view !== 'receive') return;
  onClick('#receive-close', () => { view = 'main'; receive2 = null; feedback = ''; void refresh(); });
  onData('[data-qr-kind]', (kind) => { receiveKind = kind as QrPayloadKind; feedback = ''; render(); return false; });
  onClick('#receive-copy', () => receive2 && void copy(receive2.address, 'Address copied.'));
  onClick('#receive-copy-uri', () => receive2 && void copy(
    receivePayload('eip681', receive2.address, receive2.network.chainId), 'Payment URI copied.'));
}

// --- send: compose, quote, submit, track ---------------------------------

function stopSendPoll() {
  if (sendPoll !== null) {
    clearTimeout(sendPoll);
    sendPoll = null;
  }
}

function openSend(form: Partial<SendForm> & { kind: SendAssetKind }) {
  send = { to: '', amount: '', step: 'form', quote: null, busy: false, error: '', ...form };
  view = 'send';
  feedback = '';
  render();
}

/** Read the composer's inputs back into state, so a re-render never discards them. */
function captureSendForm() {
  if (!send) return;
  const root = document.querySelector<HTMLFormElement>('#send-form');
  if (!root) return;
  const values = Object.fromEntries(new FormData(root)) as Record<string, string>;
  send.to = values.to ?? send.to;
  send.amount = values.amount ?? send.amount;
}

function sendParams(form: SendForm): Record<string, unknown> {
  return {
    kind: form.kind,
    to: form.to,
    amount: form.amount,
    ...(form.asset ? { asset: form.asset } : {}),
    ...(form.tokenId === undefined ? {} : { tokenId: form.tokenId }),
  };
}

async function quoteSend(params: Record<string, unknown>): Promise<SendQuote | null> {
  if (!send) return null;
  send.busy = true;
  send.error = '';
  render();
  try {
    const quote = await call<SendQuote>('SEND_QUOTE', params);
    send.busy = false;
    send.quote = quote;
    return quote;
  } catch (error) {
    send.busy = false;
    send.quote = null;
    send.error = error instanceof Error ? error.message : String(error);
    render();
    return null;
  }
}

/**
 * Poll the worker's send records. A record that settles while we were watching means the
 * chain state moved, so balances are re-read; without that the balance card would keep
 * showing the pre-send figure until something else refreshed it.
 */
async function loadSends(): Promise<void> {
  stopSendPoll();
  if (view !== 'main' || menu !== 'none' || !state?.keyring.unlocked) return;
  let settled = false;
  try {
    const next = await call<SendState>('SEND_STATE');
    const before = new Map((sends?.records ?? []).map((record) => [record.id, record.status]));
    settled = next.records.some((record) => {
      const previous = before.get(record.id);
      return previous !== undefined && previous !== record.status && (record.status === 'confirmed' || record.status === 'failed');
    });
    sends = next;
  } catch {
    return; // the strip is additive; a failure here must not take the wallet view down
  }
  if (settled) {
    await refresh();
    return;
  }
  render();
  if (sends?.busy) sendPoll = setTimeout(() => void loadSends(), 1200);
}

function bindSend() {
  if (view !== 'send' || !send) return;
  const form = send;
  onClick('#send-close', () => { send = null; view = 'main'; feedback = ''; void refresh(); });
  onClick('#send-back', () => { form.step = 'form'; form.error = ''; render(); });

  const asset = document.querySelector<HTMLSelectElement>('#send-asset');
  asset?.addEventListener('change', () => {
    captureSendForm();
    const [kind, address] = asset.value.split(':');
    form.kind = kind === 'erc20' ? 'erc20' : 'native';
    form.asset = kind === 'erc20' ? address as Hex : undefined;
    form.quote = null;
    form.error = '';
    render();
  });

  onClick('#send-max', () => {
    captureSendForm();
    void (async () => {
      // Max comes from the quote's own gas and fee numbers - never from the displayed
      // balance - so the amount can never disagree with the transaction that gets built.
      const quote = await quoteSend({ ...sendParams(form), amount: '' });
      if (!quote) return;
      form.amount = quote.spendable;
      render();
    })();
  });

  onSubmit('#send-form', async (values) => {
    form.to = values.to ?? '';
    form.amount = values.amount ?? form.amount;
    const quote = await quoteSend(sendParams(form));
    if (!quote) return;
    form.step = 'review';
    render();
  });

  onClick('#send-go', () => void (async () => {
    form.busy = true;
    render();
    try {
      const record = await call<SendRecord>('SEND_SUBMIT', sendParams(form));
      send = null;
      view = 'main';
      tab = 'activity'; // land on the record of what was just broadcast
      sends = null; // force the next poll to treat this as the first sighting
      if (record.status === 'failed') {
        setFeedback(record.error ?? 'The transaction could not be broadcast.', true);
      } else {
        setFeedback(`Sent ${sendRecordLabel(record)}. Tracking it below until it mines.`);
      }
      await refresh();
    } catch (error) {
      form.busy = false;
      form.error = error instanceof Error ? error.message : String(error);
      render();
    }
  })());
}

// --- nfts: load, poll, art, act ------------------------------------------

function stopNftPoll() {
  if (nftPoll !== null) {
    clearTimeout(nftPoll);
    nftPoll = null;
  }
}

async function loadNfts(): Promise<void> {
  stopNftPoll();
  if (view !== 'main' || menu !== 'none' || tab !== 'nfts') return;
  nftsLoading = true;
  try {
    nfts = await call<NftsState>('NFTS_STATE');
  } catch (error) {
    setFeedback(error instanceof Error ? error.message : String(error), true);
  } finally {
    nftsLoading = false;
  }
  render();
  void loadNftArt();
  if (nfts?.scanning) nftPoll = setTimeout(() => void loadNfts(), 800);
}

/**
 * Fetch the on-chain art for items that have some, a few at a time, then re-render once.
 * Each hit is one `eth_call` against the configured RPC - nothing else is contacted.
 */
async function loadNftArt(): Promise<void> {
  if (nftArtInFlight) return;
  const pending = (nfts?.record?.items ?? []).filter((item) => item.art === 'data' && !nftArt.has(item.id)).slice(0, 12);
  if (!pending.length) return;
  nftArtInFlight = true;
  try {
    for (const item of pending) {
      try {
        const result = await call<{ image?: string; oversize?: boolean }>('NFTS_ART', { collection: item.collection, tokenId: item.tokenId, standard: item.standard });
        nftArt.set(item.id, result.image
          ? { image: result.image }
          : { reason: result.oversize ? 'oversize' : 'empty' });
      } catch {
        nftArt.set(item.id, { reason: 'error' });
      }
    }
  } finally {
    nftArtInFlight = false;
  }
  if (tab === 'nfts' && view === 'main' && menu === 'none') render();
  void loadNftArt(); // keep going if there are more than one batch
}

async function startNftScanRun(): Promise<void> {
  setFeedback('');
  try {
    await call('NFTS_SCAN', nftRangeParams(nftRange));
  } catch (error) {
    setFeedback(error instanceof Error ? error.message : String(error), true);
  }
  await loadNfts();
}

function bindNfts() {
  if (tab !== 'nfts') return;
  const range = document.querySelector<HTMLSelectElement>('#nft-range');
  range?.addEventListener('change', () => { nftRange = range.value; render(); });
  onClick('#nft-scan', () => void startNftScanRun());
  onClick('#nft-cancel', () => void call('NFTS_CANCEL').then(() => loadNfts()).catch((error: Error) => { setFeedback(error.message, true); render(); }));
  onData('[data-refresh-nft]', async (id) => { await call('NFTS_REFRESH', { id }); await loadNfts(); return false; });
  onData('[data-remove-nft]', async (id) => { await call('NFTS_REMOVE', { id }); await loadNfts(); return false; });
  onData('[data-send-nft]', (id) => {
    const item = nfts?.record?.items.find((entry) => entry.id === id);
    if (!item) return false;
    openSend({
      kind: item.standard === 'erc1155' ? 'erc1155' : 'erc721',
      asset: item.collection,
      tokenId: item.tokenId,
      assetLabel: item.collectionName ?? item.collectionSymbol ?? shortAddress(item.collection),
      heldBalance: item.balance,
      amount: item.standard === 'erc1155' ? '1' : '',
    });
    return false;
  });
  onSubmit('#nft-form', async (values, form) => {
    await call('NFTS_ADD', { address: values.address, tokenId: values.tokenId });
    form.reset();
    setFeedback('Added - ownership confirmed on chain.');
    await loadNfts();
  });
}

// --- approvals: load, poll, act ------------------------------------------

function stopApprovalPoll() {
  if (approvalPoll !== null) {
    clearTimeout(approvalPoll);
    approvalPoll = null;
  }
}

/**
 * Approvals state is fetched on its own (never through GET_STATE) because it is polled
 * while a scan or a revoke runs, and GET_STATE would re-read balances from the RPC every
 * tick. APPROVALS_STATE only touches chrome.storage.
 */
async function loadApprovals(): Promise<void> {
  stopApprovalPoll();
  if (view !== 'main' || menu !== 'none' || tab !== 'approvals') return;
  approvalsLoading = true;
  try {
    approvals = await call<ApprovalsState>('APPROVALS_STATE');
    const selectable = new Set((approvals.record?.rows ?? []).filter((row) => !row.revoked).map((row) => row.id));
    approvalSelection = new Set([...approvalSelection].filter((id) => selectable.has(id)));
  } catch (error) {
    setFeedback(error instanceof Error ? error.message : String(error), true);
  } finally {
    approvalsLoading = false;
  }
  render();
  // Keep polling only while the worker is actually doing something; every tx state change
  // happens inside a busy run, so `scanning || busy` covers all of it.
  if (approvals?.scanning || approvals?.busy) approvalPoll = setTimeout(() => void loadApprovals(), 800);
}

async function startApprovalScan(): Promise<void> {
  approvalSelection.clear();
  approvalConfirm = null;
  setFeedback('');
  try {
    await call('APPROVALS_SCAN', approvalRangeParams());
  } catch (error) {
    setFeedback(error instanceof Error ? error.message : String(error), true);
  }
  await loadApprovals();
}

async function submitApprovalRevoke(): Promise<void> {
  const ids = approvalConfirm?.ids ?? [];
  approvalConfirm = null;
  if (!ids.length) return render();
  try {
    await call('APPROVALS_REVOKE', { ids });
    setFeedback(`Revoking ${ids.length} approval${ids.length === 1 ? '' : 's'} - one transaction each.`);
    approvalSelection.clear();
  } catch (error) {
    setFeedback(error instanceof Error ? error.message : String(error), true);
  }
  await loadApprovals();
}

function bindApprovals() {
  if (tab !== 'approvals') return;
  const range = document.querySelector<HTMLSelectElement>('#approval-range');
  range?.addEventListener('change', () => { approvalRange = range.value; render(); });
  onClick('#approval-scan', () => void startApprovalScan());
  onClick('#approval-cancel', () => void call('APPROVALS_CANCEL').then(() => loadApprovals()).catch((error: Error) => { setFeedback(error.message, true); render(); }));
  onClick('#approval-selection-clear', () => { approvalSelection.clear(); render(); });
  onClick('#approval-revoke-selected', () => { approvalConfirm = { ids: [...approvalSelection], kind: 'revoke' }; render(); });
  onClick('#approval-confirm-cancel', () => { approvalConfirm = null; render(); });
  onClick('#approval-confirm-go', () => void submitApprovalRevoke());
  document.querySelectorAll<HTMLInputElement>('[data-approval-select]').forEach((box) => box.addEventListener('change', () => {
    const id = box.dataset.approvalSelect ?? '';
    if (box.checked) approvalSelection.add(id); else approvalSelection.delete(id);
    render();
  }));
  onData('[data-approval-revoke]', (id) => { approvalConfirm = { ids: [id], kind: 'revoke' }; approvalEdit = null; render(); return false; });
  onData('[data-approval-refresh]', async (id) => { await call('APPROVALS_REFRESH', { id }); await loadApprovals(); return false; });
  // Editing an allowance uses an inline form rather than a dialog: window.prompt in an
  // action popup can take focus away and tear the popup down mid-flow, and a form is the
  // popup's own data-entry idiom.
  onData('[data-approval-edit]', (id) => { approvalEdit = id; approvalConfirm = null; render(); return false; });
  onClick('#approval-edit-cancel', () => { approvalEdit = null; render(); });
  onSubmit('#approval-edit-form', async (values) => {
    const id = approvalEdit;
    const row = approvals?.record?.rows.find((entry) => entry.id === id);
    if (!id || !row) return;
    const amount = (values.amount ?? '').trim();
    approvalEdit = null;
    await call('APPROVALS_EDIT', { id, amount });
    setFeedback(`Setting the ${row.symbol ?? shortAddress(row.asset)} allowance to ${amount}.`);
    await loadApprovals();
  });
}

function bindWallet() {
  if (view !== 'main' || !state?.keyring.unlocked || menu !== 'none') return;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((button) => button.addEventListener('click', () => {
    tab = button.dataset.tab as typeof tab;
    feedback = '';
    stopApprovalPoll();
    stopNftPoll();
    // Mark loading before the first frame so the tab never flashes an "unavailable" state
    // while the initial state round-trip is still in flight.
    if (tab === 'approvals' && !approvals) approvalsLoading = true;
    if (tab === 'nfts' && !nfts) nftsLoading = true;
    render();
    if (tab === 'approvals') void loadApprovals();
    if (tab === 'nfts') void loadNfts();
    // Opening Activity is the user seeing the outcome, which is what the toolbar badge was
    // holding out for. Re-read afterwards so the row reflects what the worker just wrote.
    if (tab === 'activity') void call('SEND_SEEN').then(() => loadSends()).catch(() => undefined);
  }));
  bindApprovals();
  bindNfts();
  onClick('#open-accounts', () => { menu = 'account'; feedback = ''; render(); });
  onClick('#open-networks', () => { menu = 'network'; feedback = ''; render(); });
  onClick('#copy-address', () => state?.keyring.address && void copy(state.keyring.address, 'Address copied.'));
  onClick('#open-send', () => openSend({ kind: 'native' }));
  onClick('#fix-seed', startAddSeed);
  onClick('#refresh-balances', () => void refreshBalances());
  onClick('#open-receive', () => void openReceive());
  onData('[data-send-token]', (address) => { openSend({ kind: 'erc20', asset: address as Hex }); return false; });
  onData('[data-remove-token]', (id) => call('TOKEN_REMOVE', { id }));
  onData('[data-revoke]', (origin) => call('PERMISSION_REVOKE', { origin }));
  onData('[data-add-token]', async (key) => {
    const token = TOKEN_CATALOG.find((t) => t.key === key);
    if (!token) return;
    await call('TOKEN_ADD', { address: token.address, symbol: token.symbol, decimals: token.decimals, name: token.name, logo: token.logo });
    setFeedback(`${token.symbol} added.`);
  });
  onSubmit('#token-form', async (values, form) => {
    const payload: Record<string, unknown> = { address: values.address };
    if (values.symbol) payload.symbol = values.symbol;
    if (values.decimals) payload.decimals = values.decimals;
    await call('TOKEN_ADD', payload);
    form.reset();
    await refresh('Token added from the active RPC.');
  });
}

// Lazy-mount the 3D mascot into the persistent popup hero when WebGL is available and
// reduced-motion is off. Runs once (the hero lives outside #app, so re-renders never
// remount three.js); the static logo is the fallback.
function mountMascot() {
  const canvas = document.querySelector<HTMLCanvasElement>('#mascot-canvas');
  if (!canvas) return;
  const gl = (() => { try { return canvas.getContext('webgl2') || canvas.getContext('webgl'); } catch { return null; } })();
  if (!gl || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const script = document.createElement('script');
  script.src = 'mascot.js';
  script.onerror = () => script.remove();
  document.body.appendChild(script);
}

/**
 * Real interaction with the wallet's own UI resets the idle clock - not renders, not the
 * background polls. An open popup nobody is touching therefore still locks on schedule.
 */
let lastPing = 0;
function pingActivity() {
  const now = Date.now();
  if (now - lastPing < 5_000) return;
  lastPing = now;
  void call('ACTIVITY_PING').catch(() => undefined);
}
for (const event of ['pointerdown', 'keydown'] as const) {
  window.addEventListener(event, pingActivity, { capture: true, passive: true });
}

mountMascot();
pingActivity(); // opening the popup is itself use of the wallet
void refresh();
