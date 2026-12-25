import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp, rm, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => readFile(path.join(root, rel), 'utf8');

test('Appearance exposes a single FORGE surface and useful live accent choices', async () => {
  const schema = await read('apps/host/src/ui/settings-store.js');
  const app = await read('apps/host/src/ui/app.js');
  const css = await read('apps/host/src/ui/forge-accent.css');
  assert.match(schema, /label: "Accent color"/);
  assert.doesNotMatch(schema, /label: "Interface theme"/);
  assert.match(app, /function applyForgeAppearance/);
  assert.match(app, /root\.style\.setProperty\("--accent-rgb"/);
  assert.match(app, /root\.dataset\.accent = key/);
  assert.match(css, /\.nav-item\.active/);
  assert.match(css, /\.desktop-shell[\s\S]*?var\(--accent\)/);
  assert.match(css, /\.settings-nav button\.active[\s\S]*?var\(--accent\)/);
  assert.match(css, /\.primary-action/);
  assert.match(css, /\.setting-select:focus/);
  assert.match(css, /\.line-chart path\[stroke\]/);
  assert.match(css, /\.sparkline\.purple-line i/);
  assert.match(css, /\.forge-game-result:hover/);
  assert.match(css, /\.forge-input-surface \.controller-hotspot\.shoulder/);
});

test('Windows build batch creates an installer and portable executable from a clean staged package', async () => {
  const bat = await read('BUILD.bat');
  const ps = await read('scripts/build-windows.ps1');
  const stage = await read('scripts/release/prepare-forge-package.mjs');
  const hostPackage = JSON.parse(await read('apps/host/package.json'));
  assert.match(bat, /build-windows\.ps1/);
  assert.match(ps, /'install', '--frozen-lockfile'/);
  assert.match(ps, /vendor-shared\.mjs/);
  assert.match(ps, /prepare-forge-package\.mjs/);
  assert.match(ps, /'--win', 'nsis', 'portable', '--x64'/);
  assert.match(stage, /@forge\/shared/);
  assert.equal(hostPackage.build?.win?.executableName, 'FORGE');
  assert.ok(hostPackage.build?.win?.target?.some((target) => target.target === 'nsis'));
});

test('Forge brand mark follows the live accent and starts with Forge Red', async () => {
  const html = await read('apps/host/src/ui/index.html');
  const app = await read('apps/host/src/ui/app.js');
  const store = await read('apps/host/src/ui/settings-store.js');
  const config = await read('apps/host/src/config.ts');
  const css = await read('apps/host/src/ui/forge-accent.css');
  assert.match(html, /<symbol id="i-forge-mark"[\s\S]*?<\/symbol>/);
  assert.match(html, /forge-mark-accent-gradient/);
  assert.doesNotMatch(html, /PC GAMING SYSTEM/);
  assert.match(app, /red:\s*\{ name: "Forge Red"/);
  assert.match(app, /ACCENTS\[key\] \|\| ACCENTS\.red/);
  assert.match(store, /default: "red"/);
  assert.match(config, /accent: 'red'/);
  assert.match(config, /accent: \['red', 'cyan'/);
  assert.match(css, /--accent:\s*#e53935/i);
  assert.match(css, /\.forge-mark-svg[\s\S]*?var\(--accent-glow\)/);
  assert.match(css, /font-size: 25px!important/);
});


test('Windows runtime staging isolates the built app from workspace-only dependencies', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'forge-stage-test-'));
  try {
    const helper = path.join(temp, 'scripts', 'release', 'prepare-forge-package.mjs');
    await mkdir(path.dirname(helper), { recursive: true });
    await writeFile(helper, await read('scripts/release/prepare-forge-package.mjs'));
    await mkdir(path.join(temp, 'apps/host/dist/_shared'), { recursive: true });
    await mkdir(path.join(temp, 'apps/host/src/ui/assets'), { recursive: true });
    await writeFile(path.join(temp, 'package.json'), JSON.stringify({ version: '0.1.0', devDependencies: { electron: '38.2.0' } }));
    await writeFile(path.join(temp, 'apps/host/package.json'), JSON.stringify({
      name: '@forge/host', version: '0.1.0', main: 'dist/main.js',
      dependencies: { '@forge/shared': 'workspace:*' },
      build: { directories: { buildResources: 'src/ui/assets', output: 'release' }, files: ['dist/**/*', 'package.json'], win: { icon: 'src/ui/assets/app-icon.ico' } }
    }));
    await writeFile(path.join(temp, 'apps/host/dist/main.js'), 'console.log("FORGE");');
    await writeFile(path.join(temp, 'apps/host/dist/_shared/index.js'), 'export const ready = true;');
    await writeFile(path.join(temp, 'apps/host/src/ui/assets/app-icon.ico'), Buffer.from([0, 0, 1, 0]));
    execFileSync(process.execPath, [helper], { cwd: temp, stdio: 'pipe' });
    const stage = path.join(temp, 'release-work/windows-app');
    const stagedPackage = JSON.parse(await readFile(path.join(stage, 'package.json'), 'utf8'));
    assert.deepEqual(stagedPackage.dependencies, {});
    assert.equal(stagedPackage.devDependencies.electron, '38.2.0');
    assert.equal(stagedPackage.productName, 'FORGE Prototype');
    assert.equal(stagedPackage.build.directories.output, path.join(temp, 'release/windows'));
    await access(path.join(stage, 'dist/main.js'));
    await access(path.join(stage, 'dist/_shared/index.js'));
    await access(path.join(stage, 'src/ui/assets/app-icon.ico'));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
