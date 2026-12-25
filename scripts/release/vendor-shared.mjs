#!/usr/bin/env node
// Copies the compiled @forge/shared package into the app's dist folder and rewrites imports to relative paths,
// so the packaged app does not depend on pnpm workspace links.
//   node scripts/release/vendor-shared.mjs <app folder> <shared dist folder>
import { cp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [appDir, sharedDist] = process.argv.slice(2);
if (!appDir || !sharedDist) throw new Error('Usage: vendor-shared.mjs <app folder> <shared dist folder>');

const dist = path.resolve(appDir, 'dist');
const target = path.join(dist, '_shared');
await rm(target, { recursive: true, force: true });
await cp(path.resolve(sharedDist), target, { recursive: true });

async function rewrite(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (full !== target) await rewrite(full); continue; }
    if (!/\.(c|m)?js$/.test(entry.name)) continue;
    const source = await readFile(full, 'utf8');
    let relative = path.relative(dir, path.join(target, 'index.js')).split(path.sep).join('/');
    if (!relative.startsWith('.')) relative = `./${relative}`;
    const next = source.replace(/(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])@forge\/shared\2/g,
      (_, lead, quote) => `${lead}${quote}${relative}${quote}`);
    if (next !== source) await writeFile(full, next);
  }
}
await rewrite(dist);
console.log('[OK] @forge/shared bundled into dist/_shared');
