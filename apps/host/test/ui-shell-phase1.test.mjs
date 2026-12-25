import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const host = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = path.resolve(host, '../..');
const ui = path.join(project, 'apps/host/src/ui');

test('active UI is desktop-focused with a universal input mapping surface', async () => {
  const html = await readFile(path.join(ui, 'index.html'), 'utf8');
  const css = await readFile(path.join(ui, 'styles.css'), 'utf8');
  assert.doesNotMatch(html, /id="to-console"|id="console-ui"|id="console-overlay"|Switch to Console mode/);
  assert.match(html, /id="desktop-ui"/);
  assert.match(html, /<symbol id="i-gamepad"[\s\S]*?<\/symbol>/);
  assert.doesNotMatch(html, /id="console-ui"/);
});

test('current UI retains universal input mapping, window chrome, and settings modules', async () => {
  const html = await readFile(path.join(ui, 'index.html'), 'utf8');
  const app = await readFile(path.join(ui, 'app.js'), 'utf8');
  const settings = await readFile(path.join(ui, 'settings-store.js'), 'utf8');
  for (const id of ['single-controller-stage', 'controller-axis-readout', 'mapping-target-box', 'mapping-list', 'mapping-save-status']) assert.ok(html.includes(`id="${id}"`), `${id} exists`);
  assert.match(html, /data-view="controls"/);
  assert.match(html, /electron-chrome\.css/);
  assert.match(html, /settings-store\.js/);
  assert.match(app, /getKeyMap/);
  assert.match(settings, /Appearance/);
  assert.match(settings, /General/);
  assert.match(settings, /Streaming/);
  assert.match(settings, /Network/);
  assert.match(settings, /Updates/);
  assert.match(settings, /Privacy & security/);
});
