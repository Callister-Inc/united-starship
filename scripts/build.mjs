import { build, context } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = resolve(root, 'dist');
const watch = process.argv.includes('--watch');

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await Promise.all([
  cp(resolve(root, 'public/manifest.json'), resolve(outdir, 'manifest.json')),
  cp(resolve(root, 'public/popup.html'), resolve(outdir, 'popup.html')),
  cp(resolve(root, 'public/approval.html'), resolve(outdir, 'approval.html')),
  cp(resolve(root, 'public/offscreen.html'), resolve(outdir, 'offscreen.html')),
  cp(resolve(root, 'public/onboarding.html'), resolve(outdir, 'onboarding.html')),
  cp(resolve(root, 'public/styles.css'), resolve(outdir, 'styles.css')),
  cp(resolve(root, 'public/icons'), resolve(outdir, 'icons'), { recursive: true }),
  cp(resolve(root, 'public/logos'), resolve(outdir, 'logos'), { recursive: true }),
]);

const options = {
  entryPoints: {
    background: resolve(root, 'src/background.ts'),
    content: resolve(root, 'src/content.ts'),
    inpage: resolve(root, 'src/inpage.ts'),
    offscreen: resolve(root, 'src/offscreen.ts'),
    popup: resolve(root, 'src/popup.ts'),
    approval: resolve(root, 'src/approval.ts'),
    onboarding: resolve(root, 'src/onboarding.ts'),
    // three.js is heavy: keep it in its own lazy-loaded chunk, never pulled into
    // the popup/service-worker critical path. onboarding.ts injects it on demand.
    mascot: resolve(root, 'src/mascot.ts'),
  },
  bundle: true,
  outdir,
  platform: 'browser',
  target: 'chrome109',
  format: 'iife',
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log(`Watching ${root}`);
} else {
  await build(options);
  console.log(`Built United Star Ship to ${outdir}`);
}
