import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = relative => readFile(path.join(root, relative), 'utf8');

test('active renderer exposes the Desktop workspace only', async () => {
  const html = await read('apps/host/src/ui/index.html');
  assert.match(html, /id=\"desktop-ui\"/);
  for (const marker of ['id=\"console-ui\"', 'id=\"console-overlay\"', 'id=\"to-console\"', 'Switch to Console mode']) assert.doesNotMatch(html, new RegExp(marker));
});

test('startup configuration is restricted to the Desktop workspace', async () => {
  const schema = await read('apps/host/src/ui/settings-store.js');
  const config = await read('apps/host/src/config.ts');
  const legacy = await read('apps/host/src/legacy-ui-settings.ts');
  assert.doesNotMatch(schema, /desktopModeOnStartup|Console Mode/);
  assert.match(config, /export type LaunchMode = 'desktop'/);
  assert.match(config, /launchMode: 'desktop'/);
  assert.match(config, /requireChoice\('launchMode', \['desktop'\]\)/);
  assert.doesNotMatch(legacy, /desktopModeOnStartup/);
});

test('only supported native window controls are exposed', async () => {
  const preload = await read('apps/host/src/preload.cts');
  const main = await read('apps/host/src/main.ts');
  assert.doesNotMatch(preload, /setConsoleFullScreen|window:console-fullscreen/);
  assert.doesNotMatch(main, /window:console-fullscreen/);
});
