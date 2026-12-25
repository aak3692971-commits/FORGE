import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFile(path.join(root, file), 'utf8');

test('every ORBIT IPC handler rejects untrusted senders and validates its input', async () => {
  const main = await read('src/main.ts');
  for (const channel of ['library:begin-add', 'orbit:search', 'orbit:choose', 'orbit:commit', 'orbit:cancel']) {
    const start = main.indexOf(`ipcMain.handle('${channel}'`);
    assert.ok(start > 0, `${channel} handler exists`);
    const body = main.slice(start, start + 700);
    assert.match(body, /isTrustedSender\(event\)/, `${channel} checks the sender`);
  }
  assert.match(main, /PENDING_ID\s*=\s*\/\^game_\[a-f0-9\]\{24\}\$\//);
});

test('the renderer can never hand a URL or path to the ORBIT downloader', async () => {
  const preload = await read('src/preload.cts');
  for (const line of preload.split('\n').filter(l => /orbit/i.test(l) && /invoke/.test(l))) {
    assert.doesNotMatch(line, /url|path|href/i, line.trim());
  }
  const search = await read('src/orbit/orbit-search.ts');
  assert.match(search, /httpsOnly/);
  assert.match(search, /requestId/);
  const main = await read('src/main.ts');
  assert.match(main, /pendingOrbitLoads\.get\(pendingId\)/);
  assert.match(main, /Invalid artwork selection/);
  assert.match(main, /Buffer\.from\(choice\.bytes\)/);
});

test('ORBIT search UI encodes provider data before injecting its templates', async () => {
  const ui = await read('src/ui/app.js');
  const start = ui.indexOf('async function handleAddGame()');
  const end = ui.indexOf('function escapeHTML(value)', start);
  const orbitUi = ui.slice(start, end);
  assert.ok(orbitUi.length > 1000, 'add game function is present');
  for (const field of ['option.title', 'option.thumbnail', 'option.provider', 'begun.suggestedName']) {
    assert.ok(orbitUi.includes(`escapeHTML(${field})`) || (field === 'option.provider' && orbitUi.includes('escapeHTML([option.provider,')) || (field === 'begun.suggestedName' && orbitUi.includes('escapeHTML(begun.suggestedName ||')), `${field} is escaped`);
  }
  assert.match(orbitUi, /beginAddGame/);
  assert.match(orbitUi, /orbitSearch/);
  assert.match(orbitUi, /orbitChoose/);
  assert.match(orbitUi, /renderArtworkReview/);
  assert.match(orbitUi, /orbitCommit/);
  assert.match(orbitUi, /data-orbit-cover-option/);
  assert.doesNotMatch(orbitUi, /insertAdjacentHTML|outerHTML/);
});

test('ORBIT files are shipped and typed', async () => {
  const copy = await read('scripts/copy-static.mjs');
  assert.match(copy, /src', 'orbit'/);
  const tsconfig = await read('tsconfig.json');
  assert.match(tsconfig, /\*\.d\.mts/);
  const lib = await read('src/orbit/orbit-lib.mjs');
  assert.match(lib, /export async function downloadImage/);
});

test('window CSP allows local and app images plus only the pinned controller artwork hosts', async () => {
  const html = await read('src/ui/index.html');
  assert.match(html, /img-src 'self' data: forge-cover:/);
  const imgSrc = html.match(/img-src\s+([^;]+);/)?.[1] || '';
  const allowedImageSources = new Set(["'self'", 'data:', 'forge-cover:', 'https://fonts.gstatic.com', 'https://www.citypng.com', 'https://img.itch.zone']);
  for (const source of imgSrc.trim().split(/\s+/)) assert.ok(allowedImageSources.has(source), `unexpected image source ${source}`);
});
