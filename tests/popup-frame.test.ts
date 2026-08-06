import { describe, expect, it } from 'vitest';

// Read through the bundler, as catalog.test.ts does - the project ships no @types/node, so
// tests reach the filesystem this way rather than through node:fs. A plain
// `import x from '../public/styles.css?raw'` yields an EMPTY string for a stylesheet, which
// would make every assertion below pass vacuously; the eager glob form returns the source.
const sources = import.meta.glob('../public/{styles.css,popup.html}', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const read = (name: string): string => {
  const source = sources[`../public/${name}`];
  expect(source, `missing ${name}`).toBeTruthy();
  return source as string;
};
const styles = read('styles.css');
const popupHtml = read('popup.html');

/**
 * Regression guard for "the extension seems to be oversized".
 *
 * Chrome renders the toolbar popup at most 800x600 and sizes the window to the page. Left to
 * grow, this page laid out 628-1113px tall depending on the tab (measured in Chrome for
 * Testing 145: tokens 796, nfts 1113, activity 631, sites 628, approvals 750), so Chrome
 * handed back a 600px window with the rest of the document scrolling behind it.
 *
 * The real check is a measurement in a real browser and cannot run in CI, which cannot load
 * an MV3 extension. What is pinned here is the structure that measurement depends on: the
 * page is bounded to the frame and the tab body is the single scroll region. If any of these
 * go, the page is free to grow past its window again.
 */
describe('the popup is bounded by the frame Chrome gives it', () => {
  const rule = (selector: string): string => {
    const at = styles.indexOf(selector);
    expect(at, `${selector} is not in styles.css`).toBeGreaterThan(-1);
    const open = styles.indexOf('{', at);
    return styles.slice(open + 1, styles.indexOf('}', open));
  };

  it('the popup page opts into the bounded shell', () => {
    // The shell is scoped to a class rather than bare `body`, because the approval window
    // and the onboarding page are full pages and must stay free to grow.
    expect(popupHtml).toMatch(/<body class="popup-page">/);
    expect(styles).toMatch(/body\.approval-page \{[^}]*min-height: 600px/);
    expect(styles).toMatch(/body\.onboarding \{[^}]*min-height: 100vh/);
  });

  it('pins the page to the popup height instead of letting it grow', () => {
    const shell = rule('body.popup-page');
    // A fixed height, not min-height: min-height is what let every tab push past 600px.
    expect(shell).toMatch(/(^|[\s;])height: 600px/);
    expect(shell).toMatch(/min-height: 0/);
    expect(shell).not.toMatch(/min-height: \d+px/);
    expect(shell).toMatch(/overflow: hidden/);
    expect(shell).toMatch(/flex-direction: column/);
  });

  it('makes the tab body the one thing that scrolls', () => {
    const main = rule('body.popup-page > main');
    expect(main).toMatch(/overflow-y: auto/);
    expect(main).toMatch(/flex: 1 1 auto/);
    // Without this a flex child floors at min-content and refuses to shrink, so the page
    // grows to fit the content again and the fix silently stops working.
    expect(main).toMatch(/min-height: 0/);
    // The caution bar and the hero hold their place rather than scrolling away.
    expect(styles).toMatch(/body\.popup-page > \.caution,\s*\n?\s*body\.popup-page > \.hero \{ flex: none/);
  });

  it('does not nest a second capped scroller inside the scrolling tab body', () => {
    // Two scrollbars, and a list that ends before the note underneath it.
    expect(styles).toMatch(/body\.popup-page \.act-list\.scroll \{[^}]*max-height: none/);
    expect(styles).toMatch(/body\.popup-page \.act-list\.scroll \{[^}]*overflow-y: visible/);
  });
});
