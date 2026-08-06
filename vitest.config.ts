import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // vitest stubs stylesheets by default, which makes even `?raw` yield an EMPTY string for
    // a .css file - so a test asserting against the stylesheet would pass vacuously against
    // "". `popup-frame.test.ts` guards a layout invariant that lives entirely in
    // public/styles.css, so the real source has to reach it.
    css: true,
  },
});
