import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(path.join(appRoot, 'dist'), { recursive: true });
await cp(path.join(appRoot, 'src', 'ui'), path.join(appRoot, 'dist', 'ui'), { recursive: true });
// FORGE ORBIT is plain .mjs (not compiled by tsc): copy it next to the compiled output.
await cp(path.join(appRoot, 'src', 'orbit'), path.join(appRoot, 'dist', 'orbit'), { recursive: true, filter: src => !/\.(d\.mts|ts)$/.test(src) });
// The patch runner is plain .mjs (not compiled by tsc) and is copied out of the app at patch time.
await mkdir(path.join(appRoot, 'dist', 'patch-installer'), { recursive: true });
await cp(path.join(appRoot, 'src', 'patch-installer', 'apply-patch-runner.mjs'), path.join(appRoot, 'dist', 'patch-installer', 'apply-patch-runner.mjs'));
