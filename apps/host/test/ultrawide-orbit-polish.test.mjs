import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildRatings } from '../src/orbit/orbit-lib.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFile(path.join(root,'src',p),'utf8');

test('Ratings are separate per supported source; no invented blended score', () => {
  const result = buildRatings({
    steam: { metacritic: { score: 87, url: 'https://www.metacritic.com/game/test' } },
    reviews: { scorePercent: 91.2, label: 'Very Positive', total: 12780 },
    rawg: { metacritic: 87, rating: 4.3, ratings_count: 711 },
    steamUrl: 'https://store.steampowered.com/app/1/',
    rawgUrl: 'https://rawg.io/games/test'
  });
  assert.deepEqual(result.map(r => r.source), ['Metacritic','Steam','RAWG']);
  assert.deepEqual(result.map(r => r.kind), ['critic','players','community']);
  assert.equal(result[0].score, 87);
  assert.equal(result[1].display,'91.2% positive');
  assert.equal(result[1].count,12780);
  assert.equal(result[2].display,'4.3/5');
});

test('No ratings are invented when data is unavailable', () => {
  assert.deepEqual(buildRatings({steam:null,reviews:null,rawg:null,steamUrl:null,rawgUrl:null}), []);
});

test('Original title logos use restricted FORGE-protocol URLs and fallback', async () => {
  const main=await read('main.ts'); const ui=await read('ui/app.js');
  const orbit=await read('orbit/orbit-search.ts'); const store=await read('library-store.ts');
  assert.match(main,/forge-cover:\/\/\$\{game\.id\}\/logo/);
  assert.match(main,/url\.pathname === '\/logo'/);
  assert.match(ui,/hybrid-title-logo/);
  assert.match(ui,/originalTitleArt\?\.addEventListener\('error'/);
  assert.match(orbit,/logoImageCandidates/);
  assert.match(store,/saveGameLogo/);
});

test('Playtime is counted only by host, with renderer display only', async () => {
  const controller=await read('library-controller.ts');
  const ui=await read('ui/app.js');
  assert.match(controller,/creditedSeconds/);
  assert.match(controller,/recordElapsed\(true\)/);
  assert.match(controller,/playWriteQueue/);
  assert.doesNotMatch(ui,/persistRunningPlaytime/);
  assert.match(ui,/phase: 'pending'/);
  assert.match(ui,/phase = 'dispatched'/);
});
