import { mkdir, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = resolve(root, 'artifacts');
const target = resolve(artifacts, 'united-star-ship-0.1.0.zip');
await mkdir(artifacts, { recursive: true });
await rm(target, { force: true });
const result = spawnSync('zip', ['-qr', target, '.'], { cwd: resolve(root, 'dist'), stdio: 'inherit' });
if (result.status !== 0) throw new Error('zip failed; install a zip utility and retry');
console.log(target);
