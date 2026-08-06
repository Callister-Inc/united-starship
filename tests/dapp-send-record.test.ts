import { describe, expect, it } from 'vitest';
import backgroundSrc from '../src/background.ts?raw';
import popupSrc from '../src/popup.ts?raw';

/**
 * Regression guard for a real-chain bug: a contract deployment asked for by a connected site
 * was signed, broadcast and MINED, and the wallet recorded nothing - no Activity row, no
 * indicator anywhere. The user's only reading of that is "the click did nothing", so they
 * press deploy again and deploy a second contract.
 *
 * The provider path lives in the service worker and CI cannot load an MV3 extension in a
 * browser, so - like `offscreen-isolation.test.ts` - the ordering invariant is pinned
 * statically against the source. The record shape itself is a pure function and is tested
 * properly in `send.test.ts`.
 */
describe('a dapp-initiated transaction is always recorded', () => {
  /** The body of `case 'sendTransaction':` in the provider router. */
  const handler = (() => {
    const start = backgroundSrc.indexOf("case 'sendTransaction': {");
    expect(start).toBeGreaterThan(-1);
    const end = backgroundSrc.indexOf("case 'personalSign':", start);
    expect(end).toBeGreaterThan(start);
    return backgroundSrc.slice(start, end);
  })();

  it('writes the record BEFORE the transaction is signed or broadcast', () => {
    const write = handler.indexOf('writeSendRecords');
    const sign = handler.indexOf("keyring<{ raw: Hex }>('SIGN_TRANSACTION'");
    const broadcast = handler.indexOf("'eth_sendRawTransaction'");
    expect(write).toBeGreaterThan(-1);
    expect(sign).toBeGreaterThan(-1);
    expect(broadcast).toBeGreaterThan(-1);
    // Ordering is the invariant: a record written only after a successful broadcast leaves a
    // failure between approval and broadcast just as silent as the bug being fixed.
    expect(write).toBeLessThan(sign);
    expect(write).toBeLessThan(broadcast);
  });

  it('records the request through the shared builder, not an ad-hoc object literal', () => {
    // The same builder the tests in send.test.ts pin, so a contract creation keeps its
    // absent `to` instead of being given a placeholder recipient here.
    expect(handler).toMatch(/dappSendRecord\(\{/);
    expect(handler).toMatch(/request: params\[0\]/);
    expect(handler).toMatch(/origin,/);
  });

  it('persists the hash the instant it exists, then watches for the receipt', () => {
    const patch = handler.indexOf("status: 'pending', hash");
    const watch = handler.indexOf('watchSend(record.id');
    expect(patch).toBeGreaterThan(-1);
    expect(watch).toBeGreaterThan(patch);
    // MV3 can evict the worker mid-wait; the hash has to be durable before the wait starts.
    expect(handler.indexOf("'eth_sendRawTransaction'")).toBeLessThan(patch);
  });

  it('records a failure rather than letting it reach only the dapp', () => {
    expect(handler).toMatch(/status: 'failed', error: message/);
    // The dapp still gets its rejection - the record is in addition to it, not instead.
    expect(handler).toMatch(/throw error;/);
  });

  it('a rejected approval records nothing, because nothing was attempted', () => {
    const approval = handler.indexOf('requestApproval(');
    const write = handler.indexOf('writeSendRecords');
    expect(approval).toBeGreaterThan(-1);
    expect(approval).toBeLessThan(write);
  });

  it('the toolbar badge is driven from the record, and needs no new permission', () => {
    expect(handler).toMatch(/refreshActionBadge\(\)/);
    expect(backgroundSrc).toMatch(/chrome\.action\.setBadgeText/);
    // A wallet asking for `notifications` at install costs more trust than it returns.
    expect(backgroundSrc).not.toMatch(/chrome\.notifications/);
  });
});

describe('Activity states what it is a record of', () => {
  it('renders a creation without claiming a recipient it does not have', () => {
    // `shortAddress(record.to)` unconditionally is what printed "undefined" at the user.
    expect(popupSrc).toMatch(/record\.to\s*\n?\s*\?\s*`to \$\{escapeHtml\(shortAddress\(record\.to\)\)\}`/);
    expect(popupSrc).toMatch(/no recipient · contract creation/);
    // A factory deployment leaves the receipt's contractAddress null: say it was not stated
    // rather than implying there is none.
    expect(popupSrc).toMatch(/deployed address not stated by the receipt/);
  });

  it('names its own boundary so an empty list cannot read as "nothing happened"', () => {
    // Empty means "nothing logged", which is not the same claim as "nothing happened".
    expect(popupSrc).toMatch(/not that nothing happened on chain/);
    expect(popupSrc).toMatch(/cannot appear here/);
    // Scoped to the selected network, by the wallet's network id rather than chainId.
    expect(backgroundSrc).toMatch(/record\.networkId === state\.activeNetwork\.id/);
  });

  it('says outright that transactions predating the log cannot be recovered', () => {
    // The case a user actually hits on upgrade: a real transaction this wallet signed BEFORE
    // it started recording. Claiming "this wallet has not signed anything" would be false.
    expect(backgroundSrc).toMatch(/sendsRecordingSince/);
    expect(backgroundSrc).toMatch(/recordingSince: await sendsRecordingSince\(\)/);
    expect(popupSrc).toMatch(/not listed and cannot be recovered/);
    expect(popupSrc).toMatch(/Look them up by hash in a block explorer/);
  });

  it('the watermark is stamped once and never moves', () => {
    // A watermark rewritten on every read would always say "today" and tell the user nothing.
    expect(backgroundSrc).toMatch(/if \(typeof stored\.sendRecordingSince === 'number'\) return stored\.sendRecordingSince;/);
  });
});
