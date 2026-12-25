import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ui = path.join(root, 'apps/host/src/ui');
const readUi = (relative) => readFile(path.join(ui, relative), 'utf8');

test('FORGE uses one sharp source vector mark across desktop branding and icons', async () => {
  const html = await readUi('index.html');
  const mark = await readUi('assets/forge-mark.svg');
  assert.match(mark, /viewBox="0 0 160 160"/);
  assert.match(mark, /<title id="title">FORGE<\/title>/);
  assert.match(html, /<symbol id="i-forge-mark" viewBox="0 0 160 160">[\s\S]*?<\/symbol>/);
  assert.ok((html.match(/class="forge-mark-svg"/g) || []).length >= 5, "all visible FORGE marks use the live inline symbol");
  assert.match(html, /class="brand-word" aria-label="FORGE">FORGE<\/div>/);
  assert.doesNotMatch(html, /PC GAMING SYSTEM/);
  assert.match(html, /id="single-controller-stage"/);
  for (const asset of ['app-icon.png', 'app-icon.ico', 'favicon.svg']) await access(path.join(ui, 'assets', asset));
  const brand = await readUi('forge-brand.css');
  assert.match(brand, /#0b0c0e/i);
  assert.match(brand, /var\(--accent\)/i, "brand accents must follow the selected accent token");
  assert.doesNotMatch(brand, /#ff873d/i, "brand styling must not hard-code the old orange accent");
  const hostPackage = JSON.parse(await readFile(path.join(root, 'apps/host/package.json'), 'utf8'));
  assert.equal(hostPackage.productName, 'FORGE Prototype');
  assert.equal(hostPackage.build.appId, 'com.forge.desktop');
  assert.equal(hostPackage.build.win.executableName, 'FORGE');
});

test('Controls uses the generic FORGE input matrix with real interactive mapping hooks', async()=>{
 const html=await readUi('index.html');const css=await readUi('forge-accent.css');const js=await readUi('app.js');
 const start=html.indexOf('<section class="page-view" data-view="controls">');
 const end=html.indexOf('</section>',start);
 const controls=html.slice(start,end);
 assert.ok(start>=0 && end>start);
 assert.match(controls,/forge-input-surface/);
 assert.doesNotMatch(controls,/PlayStation|Xbox|dualsense|xbox-controller/i);
 for(const key of ['L1','R1','L2','R2','L3','R3','A','B','X','Y']) assert.match(controls,new RegExp(`data-control="${key}"`));
 assert.match(css,/\.forge-input-surface \.controller-hotspot\.shoulder/);
 assert.match(js,/navigator\.getGamepads/);
 assert.match(js,/function saveControllerBinding/);
 assert.doesNotMatch(js,/mirrorPhysicalGamepad|classifyForgeController|loadForgeControllerModel/);
});

test('optimized backdrop is referenced and all live static styles exist', async () => {
  const html = await readUi('index.html');
  assert.match(html, /href="forge-finish\.css"/);
  await access(path.join(ui, 'assets/forge-wallpaper.webp'));
  const css = await readUi('styles.css');
  const refinement = await readUi('refinement.css');
  assert.match(css, /assets\/forge-wallpaper\.webp/);
  assert.match(refinement, /assets\/forge-wallpaper\.webp/);
  assert.doesNotMatch(css + refinement, /forge-wallpaper\.png/);
  assert.match(await readUi('forge-finish.css'), /Manrope/);
});
