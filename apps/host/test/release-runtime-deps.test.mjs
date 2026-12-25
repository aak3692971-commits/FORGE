import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const helperSource = await readFile(path.join(root, 'scripts/release/prepare-forge-package.mjs'), 'utf8');

async function project(dependencies, install) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'forge-rtdeps-'));
  const helper = path.join(temp, 'scripts', 'release', 'prepare-forge-package.mjs');
  await mkdir(path.dirname(helper), { recursive: true });
  await writeFile(helper, helperSource);
  await mkdir(path.join(temp, 'apps/host/dist/_shared'), { recursive: true });
  await mkdir(path.join(temp, 'apps/host/src/ui/assets'), { recursive: true });
  await writeFile(path.join(temp, 'package.json'), JSON.stringify({ version: '0.1.0', devDependencies: { electron: '38.2.0' } }));
  await writeFile(path.join(temp, 'apps/host/package.json'), JSON.stringify({ name: '@forge/host', version: '0.1.0', main: 'dist/main.js', dependencies, build: { files: ['dist/**/*'] } }));
  await writeFile(path.join(temp, 'apps/host/dist/main.js'), 'export {};');
  await writeFile(path.join(temp, 'apps/host/dist/_shared/index.js'), 'export const ready = true;');
  await writeFile(path.join(temp, 'apps/host/src/ui/assets/app-icon.ico'), Buffer.from([0, 0, 1, 0]));
  if (install) await install(path.join(temp, 'apps/host/node_modules'));
  return { temp, helper };
}
async function fakePackage(modules, name, version, deps = {}) {
  const dir = path.join(modules, name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, version, main: 'index.js', dependencies: deps }));
  await writeFile(path.join(dir, 'index.js'), `module.exports = '${name}';`);
}

test('packaged app ships its real runtime dependencies (ws) and still drops workspace packages', async () => {
  const { temp, helper } = await project({ '@forge/shared': 'workspace:*', ws: '8.18.3' }, async modules => {
    await fakePackage(modules, 'ws', '8.18.3', { 'ws-helper': '1.0.0' });
    await fakePackage(modules, 'ws-helper', '1.0.0');
  });
  try {
    execFileSync(process.execPath, [helper], { cwd: temp, stdio: 'pipe' });
    const stage = path.join(temp, 'release-work/windows-app');
    const staged = JSON.parse(await readFile(path.join(stage, 'package.json'), 'utf8'));
    assert.deepEqual(staged.dependencies, { ws: '8.18.3' });
    await access(path.join(stage, 'node_modules/ws/index.js'));
    await access(path.join(stage, 'node_modules/ws-helper/index.js'));
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('staging fails loudly when a runtime dependency is not installed', async () => {
  const { temp, helper } = await project({ ws: '8.18.3' }, null);
  try {
    assert.throws(() => execFileSync(process.execPath, [helper], { cwd: temp, stdio: 'pipe' }), /Runtime dependency "ws" is not installed/s);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('the signaling server dependency is declared by the host package', async () => {
  const host = JSON.parse(await readFile(path.join(root, 'apps/host/package.json'), 'utf8'));
  assert.ok(host.dependencies?.ws, 'ws must stay a runtime dependency; the release stager copies it into the app');
});
