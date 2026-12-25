import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFile(path.join(root, file), 'utf8');

test('Add Game presents verified artwork options before committing the game', async () => {
  const ui = await read('src/ui/app.js');
  const main = await read('src/main.ts');
  const preload = await read('src/preload.cts');
  const orbit = await read('src/orbit/orbit-search.ts');
  assert.match(ui, /Choose your cover artwork/);
  assert.match(ui, /data-orbit-cover-option/);
  assert.match(ui, /api\.orbitCommit\(pendingId, selectedCoverIndex\)/);
  assert.match(ui, /Back to matches/);
  assert.match(main, /ipcMain\.handle\('orbit:commit'/);
  assert.match(main, /pendingOrbitLoads\.set\(pendingId, loaded\.loaded\)/);
  assert.match(preload, /orbitCommit:/);
  assert.match(ui, /typeof api\.orbitCommit !== "function"/);
  assert.match(orbit, /coverChoices/);
});

test('Home and Library distinguish empty, loading and unavailable data states', async () => {
  const html = await read('src/ui/index.html');
  const ui = await read('src/ui/app.js');
  assert.match(html, /Loading local library…/);
  assert.match(ui, /function renderLibraryUnavailable/);
  assert.match(ui, /Library data unavailable/);
  assert.match(ui, /Your library is empty/);
  assert.match(ui, /No play history reported/);
  assert.match(ui, /renderConsoleLibrary\(\[\], "unavailable"\)/);
  assert.match(ui, /LIBRARY STATUS UNKNOWN/);
  assert.match(ui, /Release date not reported/);
  assert.match(ui, /data-library-retry/);
});

test('S6 artwork picker and library surfaces have narrow-window responsive rules', async () => {
  const css = await read('src/ui/styles.css');
  assert.match(css, /\.forge-artwork-grid/);
  assert.match(css, /\.forge-artwork-option\.is-selected/);
  assert.match(css, /@media\(max-width:850px\) and \(min-width:651px\)/);
  assert.match(css, /@media\(max-width:430px\)/);
});
