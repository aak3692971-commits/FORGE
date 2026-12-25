#!/usr/bin/env node
// Creates release-work/windows-app: a self-contained copy of the built host that electron-builder can package
// without following pnpm workspace links. Run from the project root after "build" and vendor-shared.
import { cp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const app = path.join(root, 'apps', 'host');
const stage = path.join(root, 'release-work', 'windows-app');
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const exists = async file => stat(file).then(() => true, () => false);

const rootPackage = await readJson(path.join(root, 'package.json'));
const hostPackage = await readJson(path.join(app, 'package.json'));
for (const needed of ['dist/main.js', 'dist/_shared/index.js']) {
  if (!await exists(path.join(app, needed))) throw new Error(`apps/host/${needed} is missing. Build the project first.`);
}

await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
await cp(path.join(app, 'dist'), path.join(stage, 'dist'), {
  recursive: true,
  filter: source => !/\.(map|tsbuildinfo|d\.ts|d\.mts|d\.cts)$/.test(source),
});
await cp(path.join(app, 'src', 'ui', 'assets'), path.join(stage, 'src', 'ui', 'assets'), { recursive: true });

// Workspace packages (@forge/shared) are already inside dist/_shared.
const dependencies = Object.fromEntries(Object.entries(hostPackage.dependencies ?? {})
  .filter(([, version]) => !String(version).startsWith('workspace:')));

/** Same lookup Node uses: walk up from the importing package until node_modules/<name> is found. */
async function findPackage(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (await exists(path.join(candidate, 'package.json'))) return realpath(candidate);
    if (path.dirname(dir) === dir) return null;
  }
}

const hoisted = new Map();
async function copyPackage(name, from, parentTarget, optional) {
  const source = await findPackage(name, from);
  if (!source) {
    if (optional) return; // binaries for other operating systems are not installed
    throw new Error(`Runtime dependency "${name}" is not installed. Run: pnpm install --frozen-lockfile`);
  }
  const manifest = await readJson(path.join(source, 'package.json'));
  const seen = hoisted.get(name);
  if (seen === manifest.version) return;
  // First version goes to the top level; a different version is nested under the package that needs it.
  const target = path.join(seen === undefined ? stage : parentTarget, 'node_modules', name);
  if (seen === undefined) hoisted.set(name, manifest.version);
  else if (await exists(target)) return;
  await cp(source, target, {
    recursive: true,
    dereference: true,
    filter: file => !path.relative(source, file).split(path.sep).includes('node_modules'),
  });
  for (const child of Object.keys(manifest.dependencies ?? {})) await copyPackage(child, source, target, false);
  for (const child of Object.keys(manifest.optionalDependencies ?? {})) await copyPackage(child, source, target, true);
}
const appReal = await realpath(app);
for (const name of Object.keys(dependencies)) await copyPackage(name, appReal, stage, false);

const build = structuredClone(hostPackage.build ?? {});
build.directories = { ...build.directories, buildResources: 'src/ui/assets', output: path.join(root, 'release', 'windows') };

// Optional streaming engine: ship it only if scripts/get-sunshine.ps1 has downloaded it.
const sunshine = path.join(app, 'vendor', 'sunshine');
const extraResources = (build.extraResources ?? []).filter(item => item.from !== 'vendor/sunshine');
if (await exists(path.join(sunshine, 'sunshine.exe'))) {
  await cp(sunshine, path.join(stage, 'vendor', 'sunshine'), { recursive: true });
  extraResources.push({ from: 'vendor/sunshine', to: 'sunshine', filter: ['**/*'] });
  console.log('[OK] Including Sunshine streaming engine');
}
build.extraResources = extraResources;

await writeFile(path.join(stage, 'package.json'), JSON.stringify({
  name: 'forge-host',
  productName: hostPackage.productName ?? 'FORGE Prototype',
  version: hostPackage.version,
  description: hostPackage.description ?? 'FORGE desktop host',
  author: 'FORGE',
  private: true,
  type: 'module',
  main: hostPackage.main,
  dependencies,
  devDependencies: { electron: rootPackage.devDependencies.electron },
  build,
}, null, 2) + '\n');
console.log(`[OK] Staged ${hoisted.size} runtime package(s) in release-work/windows-app`);
