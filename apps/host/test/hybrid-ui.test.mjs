import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ui = await readFile(path.join(root,'src/ui/app.js'), 'utf8');
const css = await readFile(path.join(root,'src/ui/hybrid-ui.css'), 'utf8');
const html = await readFile(path.join(root,'src/ui/index.html'), 'utf8');
const read = file => readFile(path.join(root,'src',file), 'utf8');

function harness() {
  const start=ui.indexOf('  // Local, per-game presentation preferences.');
  const end=ui.indexOf('  function renderHomeLibrary(games,',start);
  assert.ok(start>0 && end>start);
  const slice=ui.slice(start,end);
  // Pure functions are evaluated with controlled stubs; no Electron, DOM, or network.
  const code=`const hybridPrefs={};\nfunction gameCover(g){return g?.metadata?.cover?.url || '';}\n${slice.match(/  function hybridSettings\(game\)[\s\S]*?(?=  function saveHybridSettings\(game)/)[0]}\n${slice.match(/  function hybridCandidates\(game\)[\s\S]*?(?=  function hybridSelectedImage\(game)/)[0]}\n${slice.match(/  function hybridSelectedImage\(game[\s\S]*?(?=  function artBackground\(el)/)[0]}\n({ hybridSettings, hybridCandidates, hybridSelectedImage, hybridPrefs });`;
  return vm.runInNewContext(code,{});
}

test('hybrid game details navigation and visual assets are shipped',()=>{
  assert.match(html,/href="hybrid-ui.css"/);
  assert.match(ui,/function openGameDetails\(gameId\)/);
  for(const name of ['overview','media','requirements','technical']) assert.match(ui,new RegExp(`hybridPanel\\("${name}"`));
  for(const name of ['hybrid-play','hybrid-hero','hybrid-details-nav','hybrid-art-editor','hybrid-media-grid','hybrid-spec-grid']) assert.match(css,new RegExp(`\\.${name}`));
});
test('hybrid artwork picks landscape ahead of cover and honors saved choice',()=>{
  const h=harness();
  const game={id:'game_123',metadata:{cover:{url:'cover.png'},screenshots:['wide1.jpg','wide2.jpg']}};
  assert.equal(h.hybridSelectedImage(game).url,'wide1.jpg');
  h.hybridPrefs[game.id]={source:'shot-1'};
  assert.equal(h.hybridSelectedImage(game).url,'wide2.jpg');
  h.hybridPrefs[game.id]={source:'cover'};
  assert.equal(h.hybridSelectedImage(game).url,'cover.png');
});
test('artwork editor bounds invalid settings safely',()=>{
  const h=harness();const g={id:'game_test'};
  h.hybridPrefs[g.id]={x:999,y:-1,shade:200,fit:'invalid',source:'shot-5'};
  assert.equal(h.hybridSettings(g).x,100);
  assert.equal(h.hybridSettings(g).y,0);
  assert.equal(h.hybridSettings(g).shade,90);
  assert.equal(h.hybridSettings(g).fit,'cover');
});
test('missing artwork returns null so default presentation remains graceful',()=>{
  const h=harness();
  assert.equal(h.hybridSelectedImage({id:'empty',metadata:{}}),null);
});
test('controls are wired for gallery, shade and focus, favorite and running state',()=>{
  for(const needle of ['data-hybrid-shot','data-hybrid-read-more','data-hybrid-favorite','data-art-x','data-art-y','data-art-shade','data-art-fit','data-hybrid-gallery-step','getGameProcessState','aria-selected','aria-pressed']) assert.ok(ui.includes(needle),needle);
  assert.match(css,/focus-visible/);
});
test('native host process state remains IPC guarded and does not trust renderer paths',async()=>{
  const main=await read('main.ts');const preload=await read('preload.cts');const lib=await read('library-controller.ts');
  const block=main.slice(main.indexOf("ipcMain.handle('library:process-state'"), main.indexOf("ipcMain.handle('library:list'"));
  assert.match(block,/isTrustedSender\(event\)/);
  assert.match(block,/game_\[a-f0-9\]/);
  assert.match(preload,/getGameProcessState/);
  assert.match(lib,/launchedProcesses/);
});
