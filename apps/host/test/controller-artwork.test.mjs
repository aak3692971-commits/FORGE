import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ui = path.resolve(here, '..', 'src', 'ui');
const read = (...parts) => readFile(path.join(ui, ...parts), 'utf8');

test('Controls uses a clean universal input surface with no vendor controller artwork', async () => {
  const html = await read('index.html');
  const start = html.indexOf('<section class="page-view" data-view="controls">');
  const end = html.indexOf('</section>', start);
  assert.ok(start >= 0 && end > start, 'Controls view exists');
  const controls = html.slice(start, end);
  assert.match(controls, /forge-input-surface/);
  assert.match(controls, /Universal Gamepad/);
  assert.doesNotMatch(controls, /PlayStation|Xbox|dualsense|xbox-controller|forge-controller-frame|controller-family-switch/i);
  assert.doesNotMatch(html, /forge-controller-data-(?:xbox|ps5)/);
  assert.match(html, /<symbol id="i-gamepad"/);
  assert.doesNotMatch(html, /i-dualsense|dual[sS]ense/i, 'active renderer uses a platform-neutral gamepad icon');
});

test('Universal controls retain keyboard mapping, pointer interactions and Gamepad API feedback', async () => {
  const html = await read('index.html');
  const js = await read('app.js');
  for (const control of ['A','B','X','Y','L1','R1','L2','R2','L3','R3','Select','Start','DpadUp','DpadDown','DpadLeft','DpadRight']) {
    assert.match(html, new RegExp(`data-control="${control}"`), `${control} control is present`);
  }
  assert.match(js, /navigator\.getGamepads/);
  assert.match(js, /controllerPreviewState\.pointerPressed\.add/);
  assert.match(js, /updateDraggedStick/);
  assert.match(js, /function selectControllerControl/);
  assert.match(js, /function saveControllerBinding/);
  assert.doesNotMatch(js, /mirrorPhysicalGamepad|classifyForgeController|loadForgeControllerModel/);
});

test('FORGE input surface and brand resources are local assets', async () => {
  const html = await read('index.html');
  assert.match(html, /forge-accent\.css/);
  assert.match(await read('forge-accent.css'), /forge-input-surface/);
  assert.match(await read('assets', 'forge-mark.svg'), /<svg/);
});
