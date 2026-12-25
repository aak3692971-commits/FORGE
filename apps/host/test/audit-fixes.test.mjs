import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..');
const ui = path.resolve(here, '..', 'src', 'ui');
const read = (...p) => readFile(path.join(...p), 'utf8');

test('library order parses ISO dates (Number(ISO) is NaN)', async () => {
  const js = await read(ui, 'app.js');
  assert.doesNotMatch(js, /Number\([a-z]\.lastPlayedAt/);
  assert.match(js, /Date\.parse\(b\.lastPlayedAt/);
});

test('UI image CSP remains restrictive and Controls uses the universal input surface', async () => {
  const [html, css, js] = await Promise.all([read(ui, 'index.html'), read(ui, 'styles.css'), read(ui, 'app.js')]);
  for (const text of [html, css, js]) assert.doesNotMatch(text, /unsplash/i);
  const imgSrc = html.match(/img-src\s+([^;]+);/)?.[1];
  assert.ok(imgSrc, 'img-src directive is present');
  const allowed = new Set(["'self'", 'data:', 'forge-cover:', 'https://fonts.gstatic.com']);
  for (const source of imgSrc.trim().split(/\s+/)) assert.ok(allowed.has(source), `unexpected image source ${source}`);
  assert.match(html, /<symbol id="i-gamepad"/);
  assert.match(html, /class="forge-input-surface"/);
  assert.doesNotMatch(html, /i-dualsense|assets\/dualsense-mode\.svg|forge-controller-frame/i);
  assert.match(html, /i-forge-mark|assets\/forge-mark\.svg/);
  assert.doesNotMatch(html, /frame-ancestors/);
});

test('PC CPU/RAM values are populated from the native host, not fabricated percentages', async () => {
  const html = await read(ui, 'index.html');
  assert.doesNotMatch(html, /41%|68%|54%|12\.4 Mbps|8\.6 \/ 16 GB/);
  assert.match(html, /usageCpu/);
  assert.match(html, /sidebar-cpu/);
  const uiSource = await read(ui, 'app.js');
  assert.match(uiSource, /getSystemStats/);
  assert.match(html, /id="usageCpu"/);
});

test('core body text is readable and buttons have visible keyboard focus', async () => {
  const css = await read(ui, 'styles.css');
  assert.match(css, /html,body\{[^}]*font-size:14px/);
  assert.match(css, /button:focus-visible\{[^}]*outline:2px/);
});

test('a close button never hides a whole dialog for good', async () => {
  const js = await read(ui, 'app.js');
  assert.doesNotMatch(js, /querySelectorAll\('\.close-card'\)/);
});

test('system stats reader returns real, bounded numbers', async () => {
  const { createStatsReader } = await import('../dist/system-stats.js');
  let idle = 0; let busy = 0;
  const fake = {
    cpus: () => [{ speed: 3600, times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }],
    totalmem: () => 16 * 1024 ** 3,
    freemem: () => 4 * 1024 ** 3
  };
  const read = createStatsReader(fake);
  idle += 50; busy += 50;
  const stats = read();
  assert.equal(stats.cpuPercent, 50);
  assert.equal(stats.cpuGhz, 3.6);
  assert.equal(stats.ramPercent, 75);
  assert.equal(stats.ramUsedGb, 12);
  assert.equal(stats.ramTotalGb, 16);
});

test('update settings come from env first, then from small files', async () => {
  const { loadUpdateSettings } = await import('../dist/update/settings.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nx-upd-'));
  assert.deepEqual(await loadUpdateSettings(dir, {}), { manifestUrl: '', publicKeyB64: '' });
  await writeFile(path.join(dir, 'update-url.txt'), '\uFEFFhttps://example.test/m.json\r\n');
  await writeFile(path.join(dir, 'update-public-key.txt'), 'KEY123\n');
  assert.deepEqual(await loadUpdateSettings(dir, {}), { manifestUrl: 'https://example.test/m.json', publicKeyB64: 'KEY123' });
  assert.equal((await loadUpdateSettings(dir, { FORGE_UPDATE_MANIFEST_URL: 'https://env.test/m.json' })).manifestUrl, 'https://env.test/m.json');
});

test('an unset update key means "not configured", not "up to date"', async () => {
  const { checkUpdate } = await import('../dist/update/updater.js');
  const result = await checkUpdate('1.0.0', 'https://example.test/m.json', 'REPLACE_WITH_RELEASE_PUBLIC_KEY_BASE64');
  assert.equal(result.available, false);
  assert.equal(result.reason, 'Update service not configured');
});

test('updater helpers: backup must be outside the install folder; zip must be a real zip', async () => {
  const { isInsideFolder, assertZipFile } = await import('../dist/update/updater.js');
  assert.equal(isInsideFolder('C:\\Apps\\FORGE', 'C:\\Apps\\FORGE\\backup.zip'), process.platform === 'win32');
  assert.equal(isInsideFolder('/opt/forge', '/opt/forge/backup.zip'), true);
  assert.equal(isInsideFolder('/opt/forge', '/opt/forge-backups/b.zip'), false);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nx-zip-'));
  const fake = path.join(dir, 'x.zip'); await writeFile(fake, 'not a zip at all, just text here.');
  await assert.rejects(() => assertZipFile(fake), /valid zip/);
  const good = path.join(dir, 'ok.zip'); await writeFile(good, Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(40)]));
  await assertZipFile(good);
  await assert.rejects(() => assertZipFile(path.join(dir, 'x.txt')), /\.zip/);
});

test('new IPC handlers check the sender and the bridge exposes them', async () => {
  const main = await read(here, '..', 'src', 'main.ts');
  const preload = await read(here, '..', 'src', 'preload.cts');
  for (const channel of ['patch:status', 'patch:choose', 'patch:apply', 'patch:rollback', 'patch:last-result', 'system:stats']) {
    const start = main.indexOf(`ipcMain.handle('${channel}'`);
    assert.ok(start > 0, channel);
    assert.match(main.slice(start, start + 220), /isTrustedSender/);
    assert.match(preload, new RegExp(channel));
  }
  assert.doesNotMatch(main, /update:from-file/, 'the old stub handler is gone');
});

test('host name comes from the machine, is sanitised, and no placeholder name ships in the UI', async () => {
  const { createStatsReader, safeHostName } = await import('../dist/system-stats.js');
  assert.equal(safeHostName('MY-PC'), 'MY-PC');
  assert.equal(safeHostName('<b>x</b>\n'), 'bx/b');
  assert.equal(safeHostName(''), 'This PC');
  assert.equal(safeHostName(undefined), 'This PC');
  assert.equal(safeHostName('a'.repeat(200)).length, 63);
  const fake = { cpus: () => [{ speed: 1000, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }], totalmem: () => 1024 ** 3, freemem: () => 1024 ** 3 / 2, hostname: () => 'DESK-42' };
  assert.equal(createStatsReader(fake)().hostName, 'DESK-42');
  const [html, js] = await Promise.all([read(ui, 'index.html'), read(ui, 'app.js')]);
  assert.doesNotMatch(html + js, /ORION-DESKTOP/);
  assert.match(html, /data-host-name/);
});
