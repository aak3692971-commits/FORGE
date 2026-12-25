import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const ts = require('typescript');
const temp = await mkdtemp(path.join(os.tmpdir(), 'forge-audit-'));
const source = await readFile(path.join(root, 'apps/host/src/legacy-ui-settings.ts'), 'utf8');
const emitted = ts.transpileModule(source, { fileName: 'legacy-ui-settings.ts', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }, reportDiagnostics: true });
assert.deepEqual((emitted.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
const filename = path.join(temp, 'legacy-ui-settings.cjs');
await writeFile(filename, emitted.outputText);
const { LegacyUiSettingsStore, sanitizeLegacyUiSettings, nativeConfigPatchFromLegacy, legacySettingsFromConfig } = createRequire(filename)(filename);

const hostConfig = {
  profileName: 'Living Room PC', launchMode: 'console', startWithWindows: true, keepInTray: false, qualityPreset: '720p',
  appearance: { theme: 'midnight', accent: 'cyan', reducedMotion: false },
  streaming: { encoder: 'nvenc' },
  video: { fps: 60 }
};

test('legacy renderer settings honor v4 config as the native source of truth', () => {
  const settings = legacySettingsFromConfig(hostConfig, { language: 'French', theme: 'earth', profileName: 'Old' });
  assert.equal(settings.language, 'French');
  assert.equal(settings.theme, 'midnight');
  assert.equal(settings.profileName, 'Living Room PC');
  assert.equal('desktopModeOnStartup' in settings, false);
  assert.equal(hostConfig.launchMode, 'console', 'legacy fixture retains the old value to exercise migration');
  assert.equal(settings.startWithWindows, true);
  assert.equal(settings.encoder, 'nvenc');
});

test('bad native preferences are rejected and unknown keys cannot be stored', () => {
  assert.throws(() => sanitizeLegacyUiSettings({ theme: '../../escape' }), /Invalid setting/);
  assert.throws(() => sanitizeLegacyUiSettings({ bitrateMbps: 10000 }), /Invalid bitrate/);
  assert.throws(() => sanitizeLegacyUiSettings({ reducedMotion: 'yes' }), /Invalid setting/);
  assert.deepEqual(sanitizeLegacyUiSettings({ language: 'English', __proto__: null, outside: 'nope' }), { language: 'English' });
});

test('legacy settings map to host settings without resetting unrelated config', () => {
  assert.deepEqual(nativeConfigPatchFromLegacy({ theme: 'earth', desktopModeOnStartup: false, minimizeToTray: true, encoder: 'software', resolution: '1080p' }), {
    appearance: { theme: 'earth' }, keepInTray: true, qualityPreset: '1080p', streaming: { encoder: 'x264' }
  });
  assert.equal('qualityPreset' in nativeConfigPatchFromLegacy({ resolution: '2160p' }), false);
});

test('native ui-only preferences survive restart-style reopens and rapid writes', async () => {
  const repo = new LegacyUiSettingsStore(temp);
  await Promise.all([
    repo.setAll({ language: 'Spanish', connectionMode: 'direct', theme: 'earth' }),
    repo.setAll({ language: 'French', connectionMode: 'relay', theme: 'obsidian' })
  ]);
  const reopened = new LegacyUiSettingsStore(temp);
  const read = await reopened.getAll(hostConfig);
  assert.equal(read.language, 'French');
  assert.equal(read.connectionMode, 'relay');
  assert.equal(read.theme, 'midnight');
  assert.equal(read.profileName, 'Living Room PC');
  await rm(temp, { recursive: true, force: true });
});

test('restored renderer exposes real launch and settings APIs through restricted preload IPC', async () => {
  const preload = await readFile(path.join(root, 'apps/host/src/preload.cts'), 'utf8');
  const main = await readFile(path.join(root, 'apps/host/src/main.ts'), 'utf8');
  const library = await readFile(path.join(root, 'apps/host/src/library-controller.ts'), 'utf8');
  for (const channel of ['settings:ui:get-all', 'settings:ui:set-all', 'library:launch', 'patch:choose']) {
    assert.ok(main.includes(`ipcMain.handle('${channel}'`), `${channel} registered`);
    assert.ok(preload.includes(`ipcRenderer.invoke('${channel}'`), `${channel} is exposed`);
  }
  assert.match(library, /item\.id === id && item\.status === 'verified'/);
  assert.match(library, /shell: false/);
  assert.match(main, /isTrustedSender\(event\)/);
});

test('PINs use a cryptographically secure generator', async () => {
  const signaling = await readFile(path.join(root, 'apps/host/src/networking/signaling-core.ts'), 'utf8');
  assert.match(signaling, /randomInt\(0,\s*1_000_000\)/);
});
