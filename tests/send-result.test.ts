import { describe, expect, it } from 'vitest';
import approvalSrc from '../src/approval.ts?raw';
import backgroundSrc from '../src/background.ts?raw';
import {
  SEND_FOLLOW_MS,
  SEND_RECORD_GRACE_MS,
  SEND_SIGNING_STALE_MS,
  SEND_STALE_MS,
  describeSendOutcome,
  type SendRecord,
} from '../src/send';
import type { Hex } from '../src/shared';

/**
 * Regression guard for: "after i click confirm and send on USS, it just closes the window".
 *
 * The window was closed by the same call that RELEASED the send, so the signing, the
 * broadcast and the receipt wait all happened after it was gone and the user was told
 * nothing - not the hash, not whether it mined, not whether it reverted. A confirmed
 * deployment and a click that did nothing looked identical, which is how the same contract
 * gets deployed twice.
 *
 * The mapping from what is known to what is said is a pure function and is tested properly
 * below. The wiring lives in the service worker and an extension page, and CI cannot load an
 * MV3 extension in a browser, so - as in `dapp-send-record.test.ts` and
 * `offscreen-isolation.test.ts` - it is pinned statically against the source.
 */

const HASH = '0xaa11bb22cc33dd44ee55ff66aa77bb88cc99dd00ee11ff22aa33bb44cc55dd66' as Hex;
const NOW = 1_770_000_000_000;

function record(over: Partial<SendRecord> = {}): SendRecord {
  return {
    id: 'send-1',
    networkId: 'local-anvil',
    chainId: '0x7a69',
    rpcUrl: 'http://127.0.0.1:8545',
    from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Hex,
    to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Hex,
    kind: 'native',
    symbol: 'ETH',
    amount: '0.1',
    status: 'pending',
    createdAt: NOW - 3_000,
    updatedAt: NOW - 500,
    ...over,
  };
}

/** The screen is live and watching: the default context while a send is in flight. */
const watching = { now: NOW, confirmedAt: NOW - 3_000, watching: true };

describe('describeSendOutcome says one of exactly four things', () => {
  it('never returns a fifth state, and never an empty label or detail', () => {
    const cases = [
      describeSendOutcome(null, { ...watching, confirmedAt: NOW }),
      describeSendOutcome(null, { ...watching, confirmedAt: NOW - SEND_RECORD_GRACE_MS - 1 }),
      describeSendOutcome(record({ status: 'signing' }), watching),
      describeSendOutcome(record({ status: 'pending', hash: HASH }), watching),
      describeSendOutcome(record({ status: 'confirmed', hash: HASH, blockNumber: 42 }), watching),
      describeSendOutcome(record({ status: 'failed', error: 'nope' }), watching),
      describeSendOutcome(record({ status: 'confirmed', hash: HASH, notFound: true }), watching),
      describeSendOutcome(record(), { ...watching, unreachable: true }),
    ];
    for (const outcome of cases) {
      expect(['sending', 'confirmed', 'failed', 'unknown']).toContain(outcome.state);
      expect(outcome.label.trim().length).toBeGreaterThan(0);
      expect(outcome.detail.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('a broadcast is never reported as a confirmation', () => {
  it('a pending record with a hash is still in flight, and says so', () => {
    const outcome = describeSendOutcome(record({ status: 'pending', hash: HASH }), watching);
    expect(outcome.state).toBe('sending');
    expect(outcome.live).toBe(true);
    expect(outcome.hash).toBe(HASH);
    // The distinction stated in words, not only in a colour: a hash means the endpoint
    // accepted it and nothing more.
    expect(outcome.detail).toMatch(/not been mined yet/);
    expect(outcome.label).not.toMatch(/confirmed/i);
  });

  it('only a receipt makes it confirmed', () => {
    const outcome = describeSendOutcome(record({ status: 'confirmed', hash: HASH, blockNumber: 1234 }), watching);
    expect(outcome.state).toBe('confirmed');
    expect(outcome.live).toBe(false);
    expect(outcome.detail).toMatch(/block 1,234/);
  });

  it('a confirmed record with no block number still does not invent one', () => {
    const outcome = describeSendOutcome(record({ status: 'confirmed', hash: HASH }), watching);
    expect(outcome.state).toBe('confirmed');
    expect(outcome.detail).not.toMatch(/block/i);
  });
});

describe('a failure is reported as a failure, with the reason', () => {
  it('carries the words the node actually used rather than a generic message', () => {
    const outcome = describeSendOutcome(record({
      status: 'failed',
      hash: HASH,
      error: 'The transaction reverted on chain. The fee was still spent.',
    }), watching);
    expect(outcome.state).toBe('failed');
    expect(outcome.live).toBe(false);
    expect(outcome.error).toBe('The transaction reverted on chain. The fee was still spent.');
    // Even a failure keeps the hash: a reverted transaction is on chain and can be looked up.
    expect(outcome.hash).toBe(HASH);
  });

  it('a failure before any hash existed is still a failure, just without one', () => {
    const outcome = describeSendOutcome(record({ status: 'failed', error: 'insufficient funds' }), watching);
    expect(outcome.state).toBe('failed');
    expect(outcome.hash).toBeUndefined();
  });
});

describe('could-not-tell is a real answer and is never dressed up as failure', () => {
  it('reports the worker being unreachable as unknown, keeping the hash already seen', () => {
    const outcome = describeSendOutcome(null, { ...watching, unreachable: true, lastHash: HASH });
    expect(outcome.state).toBe('unknown');
    expect(outcome.hash).toBe(HASH);
    expect(outcome.detail).toMatch(/was not cancelled/);
  });

  it('holds "sending" while the record is still being written, then admits it is missing', () => {
    // The worker writes the record before it signs, so for a moment after Confirm there is
    // legitimately nothing to read. Calling that "gone" would be wrong.
    const soon = describeSendOutcome(null, { now: NOW, confirmedAt: NOW - 1_000, watching: false });
    expect(soon.state).toBe('sending');
    expect(soon.live).toBe(true);

    const later = describeSendOutcome(null, { now: NOW, confirmedAt: NOW - SEND_RECORD_GRACE_MS - 1, watching: false });
    expect(later.state).toBe('unknown');
    expect(later.live).toBe(false);
    expect(later.detail).toMatch(/no record of this transaction/);
  });

  it('a transaction the selected endpoint disowns is unknown, not failed', () => {
    const outcome = describeSendOutcome(record({ status: 'confirmed', hash: HASH, notFound: true }), watching);
    expect(outcome.state).toBe('unknown');
    expect(outcome.hash).toBe(HASH);
  });

  it('a send stuck at signing with a dead worker cannot claim to know what happened', () => {
    const stuck = record({ status: 'signing', updatedAt: NOW - SEND_SIGNING_STALE_MS - 1 });
    const outcome = describeSendOutcome(stuck, { now: NOW, confirmedAt: NOW - 200_000, watching: false });
    expect(outcome.state).toBe('unknown');
    expect(outcome.detail).toMatch(/whether it was ever broadcast/);
  });

  it('a slow-but-alive signing step is still "sending", not written off', () => {
    // Signing is up to three sequential RPC calls, each allowed 30s: a 40-second wait is a
    // slow endpoint, not a dead one.
    const slow = record({ status: 'signing', updatedAt: NOW - 40_000 });
    const outcome = describeSendOutcome(slow, { now: NOW, confirmedAt: NOW - 40_000, watching: false });
    expect(outcome.state).toBe('sending');
    expect(outcome.live).toBe(true);
  });

  it('gives up only after the follow window, and still shows the hash', () => {
    const abandoned = record({
      status: 'pending',
      hash: HASH,
      createdAt: NOW - SEND_FOLLOW_MS - 1_000,
      updatedAt: NOW - SEND_STALE_MS - 1_000,
    });
    const outcome = describeSendOutcome(abandoned, { now: NOW, confirmedAt: NOW - SEND_FOLLOW_MS, watching: false });
    expect(outcome.state).toBe('unknown');
    expect(outcome.hash).toBe(HASH);
    expect(outcome.live).toBe(false);
    // The wallet lost track; it must not imply the transaction did not happen.
    expect(outcome.detail).not.toMatch(/failed|did not go through/i);
  });

  it('a stale heartbeat inside the follow window is still "sending", because it can be resumed', () => {
    const stale = record({ status: 'pending', hash: HASH, createdAt: NOW - 30_000, updatedAt: NOW - SEND_STALE_MS - 1 });
    const outcome = describeSendOutcome(stale, { now: NOW, confirmedAt: NOW - 30_000, watching: false });
    expect(outcome.state).toBe('sending');
    expect(outcome.live).toBe(true);
  });

  it('an endpoint that has stopped answering becomes unknown once the follow window is out', () => {
    // The case the brief names outright: "the node stops answering". The watcher is still
    // alive and still heartbeating, so a rule keyed on a cold heartbeat alone never fires -
    // what has actually been lost is the ability to ask, and that is what is reported.
    const dead = record({ status: 'pending', hash: HASH, createdAt: NOW - SEND_FOLLOW_MS - 1_000, updatedAt: NOW - 500 });
    const outcome = describeSendOutcome(dead, {
      now: NOW,
      confirmedAt: NOW - SEND_FOLLOW_MS,
      watching: true,
      watchError: 'fetch failed',
    });
    expect(outcome.state).toBe('unknown');
    expect(outcome.hash).toBe(HASH);
    expect(outcome.detail).toMatch(/fetch failed/);
    expect(outcome.detail).not.toMatch(/failed to send|did not go through/i);
  });

  it('a transaction that is merely slow to mine is still "sending", not written off', () => {
    // Still asking, still being answered "not yet" - that is a real answer, not a loss of
    // contact, however long it has been going on.
    const slow = record({ status: 'pending', hash: HASH, createdAt: NOW - SEND_FOLLOW_MS - 60_000, updatedAt: NOW - 300 });
    const outcome = describeSendOutcome(slow, { now: NOW, confirmedAt: NOW - SEND_FOLLOW_MS, watching: true });
    expect(outcome.state).toBe('sending');
    expect(outcome.live).toBe(true);
  });

  it('surfaces the endpoint failure the worker actually hit instead of a bare "waiting"', () => {
    const outcome = describeSendOutcome(record({ status: 'pending', hash: HASH }), {
      ...watching,
      watchError: 'RPC HTTP 502: Bad Gateway',
    });
    expect(outcome.state).toBe('sending');
    expect(outcome.detail).toMatch(/RPC HTTP 502: Bad Gateway/);
  });
});

describe('the approval window follows the transaction it authorised', () => {
  it('does not close itself when a transaction is confirmed', () => {
    const decide = approvalSrc.slice(approvalSrc.indexOf('async function decide('), approvalSrc.indexOf('// --- shared pieces'));
    expect(decide).toMatch(/const follows = approved && request\?\.kind === 'transaction'/);
    // The close is now the branch that does NOT follow, rather than the unconditional exit.
    expect(decide).toMatch(/if \(!follows\) \{\s*\n\s*window\.close\(\);/);
    expect(decide).toMatch(/followSend\(request!\.sendId!/);
  });

  it('shows nothing in flight until the decision has actually been accepted', () => {
    // resolveApproval throws when its resolver is gone - which is what an MV3 eviction
    // produces, and an approval window left open while someone reads it is the ideal
    // condition for one. Rendering "Sending" optimistically would leave that error sitting
    // under a live in-flight screen for a transaction that was never released.
    const decide = approvalSrc.slice(approvalSrc.indexOf('async function decide('), approvalSrc.indexOf('// --- shared pieces'));
    const accepted = decide.indexOf("await background('APPROVAL_DECIDE'");
    const paint = decide.indexOf("renderResult({ state: 'sending'");
    expect(accepted).toBeGreaterThan(-1);
    expect(paint).toBeGreaterThan(-1);
    expect(paint).toBeGreaterThan(accepted);
    // And the failure still lands on the review screen, which is the accurate one.
    expect(decide).toMatch(/app\.insertAdjacentHTML\('afterbegin', `<p class="error">/);
  });

  it('the worker stops tearing the window down for an approved transaction', () => {
    const resolve = backgroundSrc.slice(
      backgroundSrc.indexOf('async function resolveApproval('),
      backgroundSrc.indexOf('function requirePermission('));
    expect(resolve).toMatch(/const follows = approved && pending\?\.kind === 'transaction';/);
    expect(resolve).toMatch(/if \(!follows && resolver\.windowId !== undefined\) await chrome\.windows\.remove/);
    // A rejection, and every request that has nothing further to report, still closes.
    expect(resolve).not.toMatch(/^\s*await chrome\.windows\.remove\(resolver\.windowId\)/m);
  });

  it('hands the window the record id BEFORE the approval, so it knows what to follow', () => {
    const handler = backgroundSrc.slice(
      backgroundSrc.indexOf("case 'sendTransaction': {"),
      backgroundSrc.indexOf("case 'personalSign':"));
    const mint = handler.indexOf('const sendId = crypto.randomUUID();');
    const ask = handler.indexOf('requestApproval(');
    expect(mint).toBeGreaterThan(-1);
    expect(mint).toBeLessThan(ask);
    expect(handler).toMatch(/payload: params\[0\], sendId,/);
    // And it is the SAME id the record is written under - two ids would leave the window
    // watching a record that never appears.
    expect(handler).toMatch(/id: sendId,/);
  });

  it('keeps the request in memory, because deciding deletes it from storage', () => {
    // resolveApproval removes the pending record, so a post-Confirm APPROVAL_GET returns null
    // and the result screen would lose the origin and the endpoint it must still name.
    expect(approvalSrc).toMatch(/let request: PendingApproval \| null = null;/);
    expect(approvalSrc).toMatch(/request = pending;/);
    expect(backgroundSrc).toMatch(/const pending = \(current\.pendingApprovals \?\? \[\]\)\.find\(\(item\) => item\.id === id\);/);
  });

  it('polls a dedicated message so watching a send cannot hold the wallet unlocked', () => {
    // handleUi runs the auto-lock check; a ~1s poll routed through it would keep the wallet's
    // idle deadline under constant pressure. Only pointerdown/keydown count as activity.
    expect(backgroundSrc).toMatch(/message\.type === 'APPROVAL_SEND_STATE'/);
    expect(approvalSrc).toMatch(/background\('APPROVAL_SEND_STATE', \{ sendId \}\)/);
    expect(approvalSrc).not.toMatch(/ACTIVITY_PING/);
  });

  it('restarts a lost watch before it samples whether one is running', () => {
    const state = backgroundSrc.slice(
      backgroundSrc.indexOf('async function approvalSendState('),
      backgroundSrc.indexOf('function sendRecordNetwork('));
    const restart = state.indexOf('void watchSend(');
    const sample = state.indexOf('sendWatchers.get(record.id)');
    expect(restart).toBeGreaterThan(-1);
    // Sampling first would render one frame of "could not tell" that immediately reverts.
    expect(restart).toBeLessThan(sample);
    // The receipt is chased on the endpoint the transaction actually went to.
    expect(state).toMatch(/sendRecordNetwork\(record/);
    expect(backgroundSrc).toMatch(/rpcUrl: record\.rpcUrl,/);
  });

  it('reports the endpoint failure from worker memory, not from the persisted record', () => {
    // A "the node stopped answering" stamped on the record would outlive the condition and
    // still be sitting on a transaction that has since mined.
    expect(backgroundSrc).toMatch(/const sendWatchers = new Map<string, \{ lastError\?: string \}>\(\);/);
    expect(backgroundSrc).toMatch(/watcher\.lastError = error instanceof Error/);
    expect(backgroundSrc).toMatch(/delete watcher\.lastError;/);
    // The heartbeat must survive a failed read: it is what tells a stalled watcher apart from
    // an evicted one.
    const watch = backgroundSrc.slice(backgroundSrc.indexOf('async function watchSend('), backgroundSrc.indexOf('async function refreshActionBadge'));
    expect(watch).toMatch(/patchSendRecord\(id, \(current\) => current\);/);
  });
});

describe('the result screen never leaves the user without a way out', () => {
  it('renders a Close button the user presses, in every state', () => {
    // Rendered unconditionally, outside any state branch - a close control that only appears
    // on success is exactly the "did it work?" the window is here to answer.
    expect(approvalSrc).toMatch(/<button id="result-close" type="button">Close<\/button>/);
    const render = approvalSrc.slice(approvalSrc.indexOf('function renderResult('), approvalSrc.indexOf('async function followSend('));
    expect(render).toMatch(/result-close.*addEventListener\('click', \(\) => window\.close\(\)\)/);
    // Nothing closes the window on a timer.
    expect(render).not.toMatch(/setTimeout\([^)]*window\.close/);
  });

  it('offers a re-check once it has stopped polling, and not while it is still live', () => {
    expect(approvalSrc).toMatch(/\$\{outcome\.live \? '' : '<button class="secondary" id="result-recheck"/);
    // A re-check must not re-enter the grace window and re-hide a genuinely missing record.
    expect(approvalSrc).toMatch(/followSend\(request\.sendId, 0\)/);
  });

  it('says outright that closing does not cancel or lose the transaction', () => {
    expect(approvalSrc).toMatch(/Closing this window does not cancel anything and does not lose the record/);
  });

  it('escapes the node-supplied reason and the hash rather than trusting them', () => {
    expect(approvalSrc).toMatch(/outcome\.error \? `<div class="send-warn">\$\{escapeHtml\(outcome\.error\)\}<\/div>/);
    expect(approvalSrc).toMatch(/<span class="address">\$\{escapeHtml\(outcome\.hash\)\}<\/span>/);
  });

  it('says so plainly when there is no hash, rather than rendering an empty row', () => {
    expect(approvalSrc).toMatch(/No transaction hash yet\./);
  });

  it('stops polling once the answer can no longer change', () => {
    expect(approvalSrc).toMatch(/if \(outcome\.live\) poll = setTimeout\(/);
  });
});
